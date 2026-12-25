// A clean stop: at once when nothing runs, after the running work otherwise,
// and with a record of what was cut short.
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('node:events');
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const file = require.resolve('../lib/lab-manager');
let finishDeploy;
require.cache[file] = {
  id: file, filename: file, loaded: true,
  exports: { deploy: () => new Promise((resolve) => { finishDeploy = resolve; }), invalidateVmStatuses() {} },
};
const { stop, countChanges, waitMs } = require('../lib/shutdown');
const { withLock, activeCount } = require('../lib/async-lock');
const labBridge = require('../lib/lab-bridge');
const audit = require('../lib/audit/log');

const nothing = { servers: [], wss: { clients: new Set() }, limitMs: 400, abortMs: 50 };
const took = async (fn) => { const t = Date.now(); const result = await fn(); return { result, ms: Date.now() - t }; };

test('the time limit comes from the environment, and nonsense gives the usual one', () => {
  assert.deepEqual([undefined, '', 'x', '-1', '0', '45'].map(waitMs), [8000, 8000, 8000, 8000, 0, 45000]);
});

test('nothing running: stops at once and tells the browsers', async () => {
  const closed = [];
  const ws = Object.assign(new EventEmitter(), { close: (code) => closed.push(code) });
  ws.on('message', () => closed.push('started new work'));
  const wss = { clients: new Set([ws]) };
  const { result, ms } = await took(() => stop({ ...nothing, wss, work: [{ name: 'x', count: () => 0 }] }));
  ws.emit('message', '{}');
  assert.equal(result, true);
  assert.ok(ms < 50, `${ms} ms`);
  assert.deepEqual(closed, [1001]);
});

test('waits for work that finishes in time', async () => {
  withLock('lab', () => new Promise((resolve) => { setTimeout(resolve, 150); }));
  let cut = 0;
  const work = [{ name: 'step', count: activeCount, cut: () => { cut += 1; } }];
  assert.equal(await stop({ ...nothing, work }), true);
  assert.deepEqual([activeCount(), cut], [0, 0]);
});

test('work that is aborted in time is not recorded as cut', async () => {
  let running = 1;
  const calls = [];
  const work = [{ name: 'runbook', count: () => running, abort: () => { calls.push('abort'); running = 0; }, cut: () => calls.push('cut') }];
  assert.equal(await stop({ ...nothing, limitMs: 0, work }), false);
  assert.deepEqual(calls, ['abort']);
});

test('one step that fails does not keep the others from being recorded', async () => {
  const calls = [];
  const work = ['a', 'b'].map((name) => ({ name, count: () => 1, cut: () => { calls.push(name); throw new Error(name); } }));
  await stop({ ...nothing, limitMs: 0, work });
  assert.deepEqual(calls, ['a', 'b']);
});

test('while stopping, a new change is refused and a read is not', () => {
  const answer = {};
  const res = { status(code) { answer.code = code; return res; }, set: () => res, json(body) { answer.body = body; } };
  let passed = 0;
  countChanges({ method: 'POST' }, res, () => { passed += 1; });
  countChanges({ method: 'GET' }, res, () => { passed += 1; });
  assert.deepEqual([answer.code, passed], [503, 1]);
});

test('a lab operation that does not finish is in the activity log, with who started it', async () => {
  labBridge.startOperation('a.lab.yml', 'deploy', 'nico', '192.0.2.7');
  await new Promise(setImmediate);
  const work = [{ name: 'lab', count: labBridge.runningCount, cut: () => labBridge.recordCut('cut short') }];
  assert.equal(await stop({ ...nothing, limitMs: 100, work }), false);
  const [entry] = audit.query({ action: 'lab.deploy', limit: 1 });
  assert.deepEqual(
    [entry.user, entry.ip, entry.target, entry.result, entry.detail.error],
    ['nico', '192.0.2.7', 'a.lab.yml', 'failed', 'cut short']);
  finishDeploy();
});
