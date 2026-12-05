// Checkpoint operation history (lib/checkpoints/history.js via actions.js):
// every run's output is kept on disk, failures included, capped per lab; a
// rollback counts itself on the checkpoint.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
process.env.PROXMOX_DISK_STORAGE = 'labber';
const test = require('node:test');
const assert = require('node:assert/strict');
const { installFakePve, deployLab } = require('./checkpoints-fake');
const { runCheckpointAction } = require('../lib/checkpoints/actions');
const history = require('../lib/checkpoints/history');
const store = require('../lib/checkpoints/store');
const { inventory } = require('../lib/checkpoints/inventory');

const fake = installFakePve();
const LAB = 'hist.lab.yml';
deployLab(fake, LAB, { f5a: { vmid: 701, kind: 'f5_bigip_ve' }, f5b: { vmid: 702, kind: 'f5_bigip_ve' } });
const run = (action, options) => runCheckpointAction(action, LAB, options, 'nico', () => {});

test('a successful run is kept with its output, newest first', async () => {
  await run('checkpoint', { name: 'base', mode: 'exact' });
  await run('checkpoint-rollback', { name: 'base' });
  const entries = history.list(LAB);
  assert.deepEqual(entries.map((e) => [e.action, e.name, e.result, e.user]), [
    ['checkpoint-rollback', 'base', 'ok', 'nico'],
    ['checkpoint', 'base', 'ok', 'nico'],
  ]);
  assert.ok(entries[0].lines.some((l) => /rolled back to "base"/.test(l)));
});

test('a rollback counts itself on the checkpoint', async () => {
  await run('checkpoint-rollback', { name: 'base' });
  assert.equal(store.get(LAB, 'base').rollbacks, 2);
  const inv = await inventory();
  const cp = inv.labs.find((l) => l.lab === LAB).checkpoints[0];
  assert.equal(cp.rollbacks, 2);
  assert.ok(cp.lastRollbackAt);
});

test('a failed run is kept too, with its error', async () => {
  fake.failCreate.add(702);
  await assert.rejects(run('checkpoint', { name: 'broken', mode: 'exact' }));
  fake.failCreate.delete(702);
  const [latest] = history.list(LAB);
  assert.equal(latest.result, 'failed');
  assert.match(latest.error, /partial: f5b failed/);
  assert.ok(latest.lines.some((l) => /f5b: FAILED/.test(l)));
});

test('deletes are named by all their checkpoints; the history stays after the delete', async () => {
  await run('checkpoint-delete', { names: ['broken', 'base'] });
  assert.equal(history.list(LAB)[0].name, 'broken, base');
  assert.ok(history.list(LAB).some((e) => e.action === 'checkpoint' && e.name === 'base'));
});

test('the history is capped per lab, and so are long logs', () => {
  const lines = Array.from({ length: history.MAX_LINES + 10 }, (_, i) => `line ${i}`);
  for (let i = 0; i < history.MAX_ENTRIES + 5; i += 1) history.append('cap.lab.yml', { action: 'checkpoint', lines });
  const entries = history.list('cap.lab.yml');
  assert.equal(entries.length, history.MAX_ENTRIES);
  assert.match(entries[0].lines[0], /10 earlier line\(s\) not kept/);
  assert.equal(entries[0].lines.at(-1), `line ${history.MAX_LINES + 9}`);
});

test('history files are not mistaken for a lab with checkpoints', () => {
  assert.ok(!store.labsWithRecords().some((l) => l.endsWith('.history')));
});

test('an operation on a lab that does not exist is refused, leaving no history file', () => {
  assert.throws(() => runCheckpointAction('checkpoint-delete', 'nope.lab.yml', { names: ['x'] }, 'nico', () => {}), /no lab called/);
  assert.deepEqual(history.list('nope.lab.yml'), []);
});
