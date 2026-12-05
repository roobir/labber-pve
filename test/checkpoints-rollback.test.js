// Rolling back, deleting and listing checkpoints (lib/checkpoints/rollback.js,
// remove.js, inventory.js) against an in-memory Proxmox.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
process.env.PROXMOX_DISK_STORAGE = 'labber';
const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');
const { installFakePve, deployLab } = require('./checkpoints-fake');
const { createCheckpoint } = require('../lib/checkpoints/create');
const { rollbackCheckpoint, rollbackPreflight } = require('../lib/checkpoints/rollback');
const { deleteCheckpoints } = require('../lib/checkpoints/remove');
const { inventory } = require('../lib/checkpoints/inventory');
const store = require('../lib/checkpoints/store');
const { writeState, readState } = require('../lib/lab-files');

const fake = installFakePve();
const quiet = () => {};
const LAB = 'rb.lab.yml';
deployLab(fake, LAB, {
  fw: { vmid: 501, kind: 'paloalto_panos' },
  sms: { vmid: 502, kind: 'checkpoint_gaia' },
  spare: { vmid: 503, kind: 'fortios', status: 'stopped' },
});

test('exact rollback: hard stop, roll back, nodes resume by themselves', async () => {
  await createCheckpoint(LAB, { name: 'exact1', mode: 'exact' }, quiet);
  fake.vms[503].status = 'running'; // the "upgrade" started it
  fake.calls = [];
  await rollbackCheckpoint(LAB, { name: 'exact1' }, quiet);
  const stops = fake.calls.filter((c) => c[0] === 'stop').map((c) => c[1]).sort();
  assert.deepEqual(stops, [501, 502, 503]);
  assert.deepEqual(fake.calls.filter((c) => c[0] === 'rollback').map((c) => c[1]), [502, 501, 503], 'SMS (manager by name) first');
  assert.ok(!fake.calls.some((c) => c[0] === 'start'), 'RAM snapshots resume; nothing to start');
  assert.equal(fake.vms[503].status, 'stopped', 'stopped at checkpoint time, stopped again');
});

test('clean rollback cold-starts only the nodes that were running, managers first', async () => {
  await createCheckpoint(LAB, { name: 'clean1', mode: 'clean' }, quiet);
  fake.calls = [];
  await rollbackCheckpoint(LAB, { name: 'clean1' }, quiet);
  assert.deepEqual(fake.calls.filter((c) => c[0] === 'start').map((c) => c[1]), [502, 501]);
});

test('a partial checkpoint cannot be rolled back to', async () => {
  fake.failCreate.add(501);
  await assert.rejects(createCheckpoint(LAB, { name: 'half', mode: 'exact' }, quiet));
  fake.failCreate.delete(501);
  fake.calls = [];
  await assert.rejects(rollbackCheckpoint(LAB, { name: 'half' }, quiet), /nothing was changed/);
  assert.deepEqual(fake.calls, []);
});

test('a lab edit warns; a node added later is left alone; a redeployed node blocks', async () => {
  fs.appendFileSync(path.join(process.env.LABS_DIR, LAB), '# edited\n');
  const state = readState(LAB);
  state.nodes.newbie = { vmid: 504, kind: 'fortios' };
  fake.vms[504] = { config: { memory: '2048' }, status: 'running', snaps: [] };
  writeState(LAB, state);
  let check = await rollbackPreflight(LAB, 'exact1');
  assert.deepEqual(check.blockers, []);
  assert.ok(check.warnings.some((w) => /newbie joined the lab after/.test(w)));
  assert.ok(check.warnings.some((w) => /lab file changed/.test(w)));
  state.nodes.fw.vmid = 599;
  writeState(LAB, state);
  check = await rollbackPreflight(LAB, 'exact1');
  assert.ok(check.blockers.some((b) => /fw: was redeployed \(vmid 501 -> 599\)/.test(b)));
  state.nodes.fw.vmid = 501;
  writeState(LAB, state);
});

test('the inventory merges records with Proxmox and lists other snapshots', async () => {
  fake.vms[501].snaps.push({ name: 'manual-before-test', snaptime: 1700000000, vmstate: 0 });
  fake.vms[502].snaps = fake.vms[502].snaps.filter((s) => s.name !== 'clean1'); // deleted in Proxmox
  const inv = await inventory(() => null);
  const lab = inv.labs.find((l) => l.lab === LAB);
  assert.deepEqual(lab.checkpoints.map((c) => c.name).sort(), ['clean1', 'exact1', 'half']);
  assert.deepEqual(lab.checkpoints.find((c) => c.name === 'clean1').missing, ['sms']);
  assert.equal(lab.checkpoints.find((c) => c.name === 'exact1').ramBytes, 2 * 4096 * 1024 ** 2);
  assert.deepEqual(lab.other.map((o) => [o.name, o.nodes]), [['manual-before-test', ['fw']]]);
  assert.equal(inv.space.availBytes, 500 * 1024 ** 3);
});

test('delete removes the snapshot from every VM that has it, plus the record', async () => {
  fake.calls = [];
  await deleteCheckpoints(LAB, { names: ['half', 'manual-before-test'] }, quiet);
  assert.equal(store.get(LAB, 'half'), null);
  assert.ok(!fake.vms[501].snaps.some((s) => s.name === 'manual-before-test'));
  assert.ok(fake.calls.some((c) => c[0] === 'delete' && c[1] === 501 && c[2] === 'half'), 'the failed node\'s half-made leftover goes too');
  assert.ok(!fake.calls.some((c) => c[0] === 'delete' && c[1] === 504), 'a VM without the snapshot is skipped');
});

test('a failed delete keeps the record so it can be retried', async () => {
  fake.failDelete.add(502);
  await assert.rejects(deleteCheckpoints(LAB, { names: ['exact1'] }, quiet), /delete again to retry/);
  assert.ok(store.get(LAB, 'exact1'));
  fake.failDelete.delete(502);
  await deleteCheckpoints(LAB, { names: ['exact1'] }, quiet);
  assert.equal(store.get(LAB, 'exact1'), null);
});

test('after a destroy, deleting the old checkpoint skips the VMs that are gone', async () => {
  const GONE = 'gone.lab.yml';
  deployLab(fake, GONE, { a: { vmid: 801, kind: 'fortios' }, b: { vmid: 802, kind: 'fortios' } });
  await createCheckpoint(GONE, { name: 'old', mode: 'exact' }, quiet);
  delete fake.vms[801];
  delete fake.vms[802];
  writeState(GONE, { nodes: {} });
  await deleteCheckpoints(GONE, { names: ['old'] }, quiet);
  assert.equal(store.get(GONE, 'old'), null);
});

test('a reused vmid in another lab keeps its snapshot of the same name', async () => {
  const OLD = 'old.lab.yml';
  deployLab(fake, OLD, { x: { vmid: 901, kind: 'fortios' } });
  await createCheckpoint(OLD, { name: 'same-name', mode: 'exact' }, quiet);
  writeState(OLD, { nodes: {} }); // destroyed...
  fake.vms[901] = { config: { memory: '1024' }, status: 'running', snaps: [{ name: 'same-name', description: 'labber checkpoint of other.lab.yml (exact) by x' }] };
  const lines = [];
  await deleteCheckpoints(OLD, { names: ['same-name'] }, (l) => lines.push(l));
  assert.equal(fake.vms[901].snaps.length, 1, 'the other lab\'s snapshot is untouched');
  assert.ok(lines.some((l) => /left alone/.test(l)));
});
