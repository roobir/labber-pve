// Personal API tokens and the API routes Claude uses: lifetimes, expiry and
// revocation, token sign-in with the owner's role (and no cookie session),
// tokens cannot mint tokens, removing a user removes their tokens, and the
// operation / console routes check their input.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const { freshLabsDir } = require('./helpers');

const labsDir = freshLabsDir();
process.env.SESSION_SECRET = 'test';
fs.mkdirSync(path.join(labsDir, '.config'), { recursive: true });
const hash = bcrypt.hashSync('password1', 4);
fs.writeFileSync(path.join(labsDir, '.config', 'users.json'), JSON.stringify([
  { username: 'ada', passwordHash: hash, role: 'admin' }, { username: 'rita', passwordHash: hash, role: 'readonly' },
]));
fs.writeFileSync(path.join(labsDir, 'demo.lab.yml'), 'nodes: {}\n');
const express = require('express');
const tokens = require('../lib/access/personal-tokens');
const consoleExec = require('../lib/console-exec');
const { tokenAuth } = require('../lib/access/token-auth');
const { sessionMiddleware, requireAuth, login } = require('../lib/auth');
const { accessGuard } = require('../lib/access/policy');
const { buildUsersRoutes } = require('../routes/users');
const { buildApiV1Routes } = require('../routes/api-v1');

test('lifetimes: 90 days local, 7 days RADIUS; expired and revoked tokens fail', (t) => {
  assert.throws(() => tokens.create({ username: 'ada', source: 'local' }, { label: 'x', days: 91 }), /1-90/);
  assert.throws(() => tokens.create({ username: 'bob', source: 'radius', role: 'operator' }, { label: 'x', days: 8 }), /1-7/);
  const radius = tokens.create({ username: 'bob', source: 'radius', role: 'operator' }, { label: 'laptop' });
  assert.ok(Date.parse(radius.expiresAt) - Date.now() > 6 * 86400000 && Date.parse(radius.expiresAt) - Date.now() <= 7 * 86400000);
  assert.strictEqual(tokens.verify(radius.token).role, 'operator');
  assert.strictEqual(tokens.verify(`${radius.token}x`), null);
  tokens.revoke(radius.id);
  assert.strictEqual(tokens.verify(radius.token), null);
  const old = tokens.create({ username: 'ada', source: 'local' }, { label: 'old', days: 1 });
  const stored = fs.readFileSync(path.join(labsDir, '.config', 'personal-tokens.json'), 'utf8');
  assert.ok(!stored.includes(old.token.split('_')[2]), 'only the hash is stored');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 2 * 86400000 });
  assert.strictEqual(tokens.verify(old.token), null, 'expired after its days');
  t.mock.timers.reset();
  tokens.revoke(old.id);
});

async function startApp(t) {
  const app = express();
  app.use(express.json());
  app.use(tokenAuth);
  app.use(sessionMiddleware);
  app.use(accessGuard);
  app.post('/login', login);
  app.use(buildUsersRoutes({ requireAuth }));
  app.use(buildApiV1Routes({ requireAuth }));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { token, cookie, body } = {}) => {
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + url, { method, headers, body: body && JSON.stringify(body) });
    return { status: res.status, cookie: res.headers.get('set-cookie'), body: await res.json().catch(() => null) };
  };
  const signIn = async (username) => (await call('POST', '/login', { body: { username, password: 'password1' } })).cookie.split(';')[0];
  return { call, signIn };
}

test('RADIUS tokens made under the old 30-day limit stop after 7 days', (t) => {
  tokens.MAX_DAYS.radius = 30; // as 0.7.1 allowed
  const legacy = tokens.create({ username: 'bob', source: 'radius', role: 'operator' }, { label: 'legacy', days: 30 });
  tokens.MAX_DAYS.radius = 7;
  assert.ok(tokens.verify(legacy.token), 'still valid inside 7 days');
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 8 * 86400000 });
  assert.strictEqual(tokens.verify(legacy.token), null);
  assert.strictEqual(tokens.listFor('bob').find((x) => x.id === legacy.id).expired, true);
  t.mock.timers.reset();
  tokens.revoke(legacy.id);
});

test('a token acts as its user with their role, and never opens a cookie session', async (t) => {
  const { call, signIn } = await startApp(t);
  const ritaCookie = await signIn('rita');
  const made = await call('POST', '/api/tokens', { cookie: ritaCookie, body: { label: 'claude', days: 7 } });
  assert.strictEqual(made.status, 200);
  const token = made.body.token;
  const me = await call('GET', '/api/me', { token });
  assert.deepStrictEqual([me.status, me.body.username, me.body.role, me.cookie], [200, 'rita', 'readonly', null]);
  assert.strictEqual((await call('POST', '/api/labs/demo/operations', { token, body: { action: 'deploy' } })).status, 403, 'read-only cannot deploy');
  assert.strictEqual((await call('POST', '/api/tokens', { token, body: { label: 'chain' } })).status, 403, 'a token cannot mint tokens');
  assert.strictEqual((await call('GET', '/api/me', { token: 'lbp_000000000000_nope' })).status, 401);

  const adaCookie = await signIn('ada');
  const adaToken = (await call('POST', '/api/tokens', { cookie: adaCookie, body: { label: 'ci' } })).body.token;
  assert.strictEqual((await call('POST', '/api/labs/demo/operations', { token: adaToken, body: { action: 'explode' } })).status, 400);
  assert.strictEqual((await call('GET', '/api/labs/missing/operations', { token: adaToken })).status, 404);
  assert.deepStrictEqual((await call('GET', '/api/labs/demo/operations', { token: adaToken })).body, { running: false, action: null });
  assert.strictEqual((await call('POST', '/api/labs/demo/nodes/n1/console', { token, body: { commands: 'show version' } })).status, 400);

  assert.strictEqual((await call('DELETE', '/api/users/rita', { cookie: adaCookie })).status, 200);
  assert.strictEqual((await call('GET', '/api/me', { token })).status, 401, 'removing a user removes their tokens');
});

test('console input limits', () => {
  assert.throws(() => consoleExec.validate({ commands: Array(51).fill('x') }), /at most 50/);
  assert.throws(() => consoleExec.validate({ expect: '(' }), /not a valid regex/);
  assert.throws(() => consoleExec.validate({ expect: 'a'.repeat(201) }), /at most 200/);
  const ok = consoleExec.validate({ commands: ['show version'], expect: '#\\s*$', timeoutSeconds: 9999 });
  assert.deepStrictEqual([ok.commands.length, ok.timeoutMs, ok.wake], [1, consoleExec.LIMITS.timeoutSeconds * 1000, true]);
});

test('console exchange: wakes, waits for the prompt per command, refuses a console in use', async () => {
  const locks = require('../lib/console-locks');
  // A fake device: Enter shows a prompt; a command echoes its output, then the prompt.
  const fakeConsole = async (vmid, { onData }) => ({
    send(text) {
      const line = text.replace(/\r$/, '');
      setTimeout(() => onData(line ? `${line}\r\nversion 17.1.2\r\nbigip-a# ` : '\r\nbigip-a# '), 50);
    },
    close() {},
  });
  const deps = { resolveVmid: async () => 9001, openConsoleSession: fakeConsole };
  const result = await consoleExec.exec({ lab: 'demo.lab.yml', node: 'n1', user: 'rita', deps, body: { commands: ['show version'], expect: '#\\s*$', settleSeconds: 0.3 } });
  assert.match(result.screen, /bigip-a#/);
  assert.deepStrictEqual([result.results[0].matched, /version 17\.1\.2/.test(result.results[0].output)], [true, true]);

  const leave = locks.joinHuman(locks.lockKey('demo.lab.yml', 'n1'), 'nico');
  await assert.rejects(consoleExec.exec({ lab: 'demo.lab.yml', node: 'n1', user: 'rita', deps, body: {} }), (err) => err.status === 409 && err.holder.type === 'user');
  leave();
});
