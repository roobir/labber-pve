// Backup checkpoints (lib/checkpoints/backup.js, backup-preflight.js and the
// backup branches of create / rollback / remove / inventory): a vzdump
// archive per node instead of a snapshot, restored over the node on rollback.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
process.env.PROXMOX_DISK_STORAGE = 'labber';
const test = require('node:test');
const assert = require('node:assert/strict');
const { installFakePve, deployLab } = require('./checkpoints-fake');
const { createCheckpoint, retryCheckpoint } = require('../lib/checkpoints/create');
const { checkpointPreflight } = require('../lib/checkpoints/preflight');
const { rollbackCheckpoint, rollbackPreflight } = require('../lib/checkpoints/rollback');
const { deleteCheckpoints } = require('../lib/checkpoints/remove');
const { inventory } = require('../lib/checkpoints/inventory');
const { progressFilter } = require('../lib/checkpoints/backup');
const store = require('../lib/checkpoints/store');
const { readState, writeState, clearState } = require('../lib/lab-files');

const fake = installFakePve();
fake.perms = { ...fake.perms, 'VM.Backup': 1, 'Datastore.AllocateSpace': 1 };
const LAB = 'bk.lab.yml';
deployLab(fake, LAB, {
  fw: { vmid: 801, kind: 'paloalto_panos' },
  panorama: { vmid: 802, kind: 'paloalto_panorama', disk: 'labber:802/vm-802-disk-0.raw,size=80G' },
  spare: { vmid: 803, kind: 'fortios', status: 'stopped' },
});

test('preflight: a raw disk is fine for a backup, the storage is picked and checked', async () => {
  const snap = await checkpointPreflight(LAB, { name: 'x1', mode: 'exact' });
  assert.ok(snap.blockers.some((b) => /panorama: scsi0 is a raw file/.test(b)), 'a snapshot cannot do it');
  const c = await checkpointPreflight(LAB, { name: 'x1', mode: 'backup' });
  assert.deepEqual(c.blockers, []);
  assert.equal(c.storage, 'nas');
  assert.equal(c.estimateBytes, null, 'no backup of this lab yet');
  assert.deepEqual(c.storages.map((s) => s.storage), ['nas']);
});

test('preflight blocks on a missing VM.Backup, an unknown storage and no backup storage at all', async () => {
  const saved = fake.perms;
  fake.perms = { ...saved, 'VM.Backup': 0 };
  assert.ok((await checkpointPreflight(LAB, { name: 'x1', mode: 'backup' })).blockers.some((b) => /lacks VM.Backup/.test(b)));
  fake.perms = saved;
  assert.ok((await checkpointPreflight(LAB, { name: 'x1', mode: 'backup', storage: 'nope' })).blockers.some((b) => /"nope" does not accept backups/.test(b)));
  const storages = fake.backupStorages;
  fake.backupStorages = [];
  assert.ok((await checkpointPreflight(LAB, { name: 'x1', mode: 'backup' })).blockers.some((b) => /no storage on this node accepts backups/.test(b)));
  fake.backupStorages = storages;
});

test('a backup checkpoint archives every node, records the archives and keeps nodes as they were', async () => {
  const lines = [];
  fake.calls = [];
  await createCheckpoint(LAB, { name: 'bk1', mode: 'backup', vzMode: 'stop', user: 'nico' }, (l) => lines.push(l));
  const rec = store.get(LAB, 'bk1');
  assert.equal(rec.status, 'complete');
  assert.deepEqual(rec.backup, { storage: 'nas', vzMode: 'stop' });
  assert.deepEqual(fake.calls.map((c) => c[0]), ['backup', 'backup', 'backup']);
  assert.ok(fake.calls.every((c) => c[3] === 'stop'));
  assert.ok(Object.values(rec.nodes).every((n) => n.volid && n.sizeBytes === 2 * 1024 ** 3));
  assert.equal(rec.nodes.spare.wasRunning, false);
  assert.ok(!Object.values(fake.vms).some((v) => v.snaps.length), 'no snapshot was made');
  assert.ok(lines.some((l) => /50%/.test(l)) && !lines.some((l) => /\b9%/.test(l)), 'progress every 10%');
});

test('rollback restores each archive in start order and boots only what was running', async () => {
  fake.vms[801].snaps.push({ name: 'by-hand', snaptime: 1 });
  fake.vms[801].config.memory = '9999'; // the "upgrade"
  fake.vms[803].status = 'running';
  const check = await rollbackPreflight(LAB, 'bk1');
  assert.deepEqual(check.blockers, []);
  fake.calls = [];
  await rollbackCheckpoint(LAB, { name: 'bk1' }, () => {});
  assert.deepEqual(fake.calls.filter((c) => c[0] === 'restore').map((c) => c[1]), [802, 801, 803], 'Panorama first');
  assert.deepEqual(fake.calls.filter((c) => c[0] === 'start').map((c) => c[1]), [802, 801]);
  assert.equal(fake.vms[801].config.memory, '4096');
  assert.equal(fake.vms[803].status, 'stopped');
  assert.deepEqual(fake.vms[801].snaps, [], 'a restore drops the VM\'s snapshots');
  assert.equal(store.get(LAB, 'bk1').rollbacks, 1);
});

test('a rollback warns that snapshot checkpoints of the lab are lost, and works after a redeploy', async () => {
  store.save(LAB, { name: 'old-snap', mode: 'exact', createdAt: new Date().toISOString(), status: 'complete', nodes: {} });
  const state = readState(LAB);
  state.nodes.fw.vmid = 811;
  fake.vms[811] = { config: { memory: '1' }, status: 'running', snaps: [] };
  writeState(LAB, state);
  const check = await rollbackPreflight(LAB, 'bk1');
  assert.deepEqual(check.blockers, []);
  assert.ok(check.warnings.some((w) => /"old-snap" will be lost/.test(w)));
  assert.ok(check.warnings.some((w) => /fw was redeployed since/.test(w)));
  await rollbackCheckpoint(LAB, { name: 'bk1' }, () => {});
  assert.equal(fake.vms[811].config.memory, '4096', 'the archive went over the new VM');
  store.remove(LAB, 'old-snap');
  state.nodes.fw.vmid = 801;
  writeState(LAB, state);
});

test('a failed node makes it partial; retry backs up only that node', async () => {
  fake.failBackup.add(803);
  await assert.rejects(createCheckpoint(LAB, { name: 'bk2', mode: 'backup' }, () => {}), /partial: spare failed/);
  fake.failBackup.delete(803);
  fake.calls = [];
  await retryCheckpoint(LAB, { name: 'bk2' }, () => {});
  assert.deepEqual(fake.calls.map((c) => [c[0], c[1]]), [['backup', 803]]);
  assert.equal(store.get(LAB, 'bk2').status, 'complete');
});

test('the inventory shows the archives\' size; a deleted archive shows as missing', async () => {
  const preflight = await checkpointPreflight(LAB, { name: 'bk3', mode: 'backup' });
  assert.equal(preflight.estimateBytes, 6 * 1024 ** 3, 'the last backup checkpoint is the estimate');
  const volid = store.get(LAB, 'bk2').nodes.fw.volid;
  fake.backups = fake.backups.filter((b) => b.volid !== volid);
  const cps = (await inventory()).labs.find((l) => l.lab === LAB).checkpoints;
  const bk1 = cps.find((c) => c.name === 'bk1');
  assert.deepEqual(bk1.backup, { storage: 'nas', vzMode: 'stop', bytes: 6 * 1024 ** 3 });
  assert.deepEqual(cps.find((c) => c.name === 'bk2').missing, ['fw']);
  assert.ok((await rollbackPreflight(LAB, 'bk2')).blockers.some((b) => /fw: its archive .* is gone/.test(b)));
});

test('delete removes exactly the recorded archives, even after the lab is destroyed', async () => {
  clearState(LAB);
  fake.calls = [];
  await deleteCheckpoints(LAB, { names: ['bk1', 'bk2'] }, () => {});
  assert.equal(fake.calls.filter((c) => c[0] === 'delete-backup').length, 5, 'bk2\'s fw archive was already gone');
  assert.deepEqual(fake.backups, []);
  assert.deepEqual(store.list(LAB), []);
});

test('progress filter: every 10%, always 100% and errors', () => {
  const out = [];
  const f = progressFilter((l) => out.push(l.trim()));
  for (const l of ['INFO:   0% (0 B of 60 GiB)', 'INFO:   4% x', 'INFO:  11% x', 'INFO:  19% x', 'INFO: 100% x', 'ERROR: disk full', 'INFO: starting new backup job']) f(l);
  assert.deepEqual(out, ['0% (0 B of 60 GiB)', '11% x', '100% x', 'ERROR: disk full']);
});
