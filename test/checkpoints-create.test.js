// Taking checkpoints (lib/checkpoints/create.js + preflight.js) against an
// in-memory Proxmox: the preflight refuses before touching any VM, a failed
// node makes the checkpoint partial without stopping the others, a retry
// redoes only the failed node, and clean mode shuts down and restarts.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
process.env.PROXMOX_DISK_STORAGE = 'labber';
const test = require('node:test');
const assert = require('node:assert/strict');
const { installFakePve, deployLab } = require('./checkpoints-fake');
const { createCheckpoint, retryCheckpoint } = require('../lib/checkpoints/create');
const store = require('../lib/checkpoints/store');

const fake = installFakePve();
const quiet = () => {};
const LAB = 'upgrade.lab.yml';
deployLab(fake, LAB, {
  pan1: { vmid: 201, kind: 'paloalto_panos', memory: 7168 },
  f5a: { vmid: 202, kind: 'f5_bigip_ve', memory: 8192 },
  fgt: { vmid: 203, kind: 'fortios', memory: 2048, status: 'stopped' },
});

test('exact: running nodes are snapshotted with RAM, a stopped one disk-only', async () => {
  fake.calls = [];
  await createCheckpoint(LAB, { name: 'baseline', mode: 'exact', user: 'nico' }, quiet);
  assert.deepEqual(fake.calls, [['snapshot', 201, 'baseline', 'ram'], ['snapshot', 202, 'baseline', 'ram'], ['snapshot', 203, 'baseline', 'disk']]);
  const record = store.get(LAB, 'baseline');
  assert.equal(record.status, 'complete');
  assert.equal(record.createdBy, 'nico');
  assert.equal(record.nodes.fgt.wasRunning, false);
});

test('the preflight refuses a duplicate name before touching any VM', async () => {
  fake.calls = [];
  await assert.rejects(createCheckpoint(LAB, { name: 'baseline', mode: 'exact' }, quiet), /checkpoint not started/);
  assert.deepEqual(fake.calls, []);
});

test('the preflight refuses a bad name, a missing permission and too little space', async () => {
  const lines = [];
  await assert.rejects(createCheckpoint(LAB, { name: '1bad name', mode: 'exact' }, (l) => lines.push(l)));
  assert.ok(lines.some((l) => /starts with a letter/.test(l)));
  fake.perms = {};
  await assert.rejects(createCheckpoint(LAB, { name: 'noperm', mode: 'exact' }, (l) => lines.push(l)));
  assert.ok(lines.some((l) => /lacks VM.Snapshot/.test(l)));
  fake.perms = { 'VM.Snapshot': 1 };
  fake.availBytes = 10 * 1024 ** 3; // 15 GB of RAM to save
  await assert.rejects(createCheckpoint(LAB, { name: 'nospace', mode: 'exact' }, (l) => lines.push(l)));
  assert.ok(lines.some((l) => /RAM copies alone need about 15\.0 GB/.test(l)));
  fake.availBytes = 500 * 1024 ** 3;
  assert.equal(fake.calls.filter((c) => c[0] === 'snapshot' && c[2] !== 'baseline').length, 0);
});

test('a failing node makes it partial; the other nodes still get their snapshot', async () => {
  fake.calls = [];
  fake.failCreate.add(202);
  await assert.rejects(createCheckpoint(LAB, { name: 'pre-upgrade', mode: 'exact' }, quiet), /partial: f5a failed/);
  const record = store.get(LAB, 'pre-upgrade');
  assert.equal(record.status, 'partial');
  assert.equal(record.nodes.pan1.status, 'ok');
  assert.equal(record.nodes.f5a.status, 'failed');
  assert.match(record.nodes.f5a.error, /write failed/);
  assert.equal(record.nodes.fgt.status, 'ok', 'a later node is not skipped');
});

test('retry redoes only the failed node, removing its leftover first', async () => {
  fake.calls = [];
  fake.failCreate.delete(202);
  await retryCheckpoint(LAB, { name: 'pre-upgrade' }, quiet);
  assert.deepEqual(fake.calls, [['delete', 202, 'pre-upgrade'], ['snapshot', 202, 'pre-upgrade', 'ram']]);
  assert.equal(store.get(LAB, 'pre-upgrade').status, 'complete');
});

test('clean: shut down, snapshot disks, start again; a node that will not shut down is never forced', async () => {
  const CLEAN = 'clean.lab.yml';
  deployLab(fake, CLEAN, {
    fw: { vmid: 301, kind: 'paloalto_panos' },
    panorama: { vmid: 302, kind: 'paloalto_panorama' },
    stuck: { vmid: 303, kind: 'checkpoint_gaia' },
  });
  fake.failStop.add(303);
  fake.calls = [];
  await assert.rejects(createCheckpoint(CLEAN, { name: 'cold', mode: 'clean' }, quiet), /stuck failed/);
  assert.deepEqual(fake.calls, [
    ['shutdown', 301], ['snapshot', 301, 'cold', 'disk'],
    ['shutdown', 302], ['snapshot', 302, 'cold', 'disk'],
    ['shutdown', 303],
    ['start', 302], ['start', 301], // manager first; the stuck node is still running
  ]);
  assert.ok(!fake.calls.some((c) => c[0] === 'stop'), 'no hard stop in clean mode');
  assert.match(store.get(CLEAN, 'cold').nodes.stuck.error, /did not shut down cleanly/);
});

test('a raw disk on a directory storage is a blocker that names the fix', async () => {
  const RAW = 'raw.lab.yml';
  deployLab(fake, RAW, { big: { vmid: 401, kind: 'fortios', disk: 'labber:401/vm-401-disk-0.raw,size=8G' } });
  const lines = [];
  await assert.rejects(createCheckpoint(RAW, { name: 'x1', mode: 'exact' }, (l) => lines.push(l)));
  assert.ok(lines.some((l) => /big: scsi0 is a raw file on "labber": only qcow2/.test(l)));
});

test('exact on an all-stopped lab says so up front and is recorded as clean', async () => {
  const OFF = 'off.lab.yml';
  deployLab(fake, OFF, { pano: { vmid: 501, kind: 'paloalto_panorama', status: 'stopped' }, fw: { vmid: 502, kind: 'paloalto_panos', status: 'stopped' } });
  const lines = [];
  await createCheckpoint(OFF, { name: 'cold-start', mode: 'exact' }, (l) => lines.push(l));
  assert.ok(lines.some((l) => /every node is stopped, so this is a clean/.test(l)));
  assert.equal(store.get(OFF, 'cold-start').mode, 'clean');
  assert.ok(!fake.calls.some((c) => c[0] === 'shutdown' && [501, 502].includes(c[1])), 'nothing to shut down');
});

test('a name taken by a labber checkpoint is reported once, not once per node', async () => {
  const lines = [];
  await assert.rejects(createCheckpoint('off.lab.yml', { name: 'cold-start', mode: 'clean' }, (l) => lines.push(l)));
  assert.deepEqual(lines.filter((l) => l.startsWith('blocked:')), ['blocked: "off.lab.yml" already has a checkpoint called "cold-start"']);
});
