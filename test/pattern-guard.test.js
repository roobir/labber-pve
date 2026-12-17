// A person-written pattern must never freeze labber: a catastrophic regex is
// stopped after its time budget (lib/runbooks/pattern.js), the expect waiting
// on it fails with that error, and the console API answers 400 and releases the
// console lock. Ordinary prompt patterns keep matching as before.
const test = require('node:test');
const assert = require('node:assert');
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const { compilePattern, MATCH_BUDGET_MS } = require('../lib/runbooks/pattern');
const { Expecter } = require('../lib/runbooks/expect');
const consoleExec = require('../lib/console-exec');
const locks = require('../lib/console-locks');

const EVIL = '(a+)+$';
const EVIL_TEXT = `${'a'.repeat(40)}!`;

test('ordinary patterns still match, case-insensitively, through exec and test', () => {
  const prompt = compilePattern('[>#]\\s*$');
  const match = prompt.exec('router# ');
  assert.deepStrictEqual([match.index, match[0]], [6, '# ']);
  assert.strictEqual(compilePattern('error').test('% ERROR: bad input'), true);
  assert.strictEqual(compilePattern('(\\d+)\\.(\\d+)').exec('v17.1')[2], '1');
  assert.strictEqual(compilePattern('nope').exec('router#'), null);
});

test('a catastrophic pattern is stopped within its budget instead of hanging', () => {
  const started = Date.now();
  assert.throws(() => compilePattern(EVIL).exec(EVIL_TEXT), (err) => err.code === 'PATTERN_TOO_SLOW' && err.status === 400 && /simplify it/.test(err.message));
  assert.ok(Date.now() - started < MATCH_BUDGET_MS * 4, 'stopped near the budget');
});

test('an expect on a runaway pattern rejects with that error', async () => {
  const expecter = new Expecter();
  const waiting = expecter.expect(compilePattern(EVIL), { timeoutMs: 5000 });
  expecter.feed(EVIL_TEXT);
  await assert.rejects(waiting, (err) => err.code === 'PATTERN_TOO_SLOW');
  assert.strictEqual(expecter.pending, null, 'ready for the next expect');
});

test('console API: a runaway expect is a 400 and the console lock is released', async () => {
  const fakeConsole = async (vmid, { onData }) => ({ send: () => setTimeout(() => onData(EVIL_TEXT), 20), close() {} });
  const deps = { resolveVmid: async () => 9001, openConsoleSession: fakeConsole };
  const body = { commands: ['show version'], expect: EVIL, wake: false };
  await assert.rejects(consoleExec.exec({ lab: 'demo.lab.yml', node: 'n1', user: 'rita', deps, body }), (err) => err.status === 400 && err.code === 'PATTERN_TOO_SLOW');
  const lock = locks.acquireRunbook(locks.lockKey('demo.lab.yml', 'n1'), { runId: 'after', runbook: 'check', user: 'rita', abort() {} });
  assert.ok(lock.ok, 'the lock was released');
  lock.release();
});
