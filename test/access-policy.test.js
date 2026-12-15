// Who may do what: the per-route role table (access-policy.expected.txt), the
// guard's path folding, and the user-management rules end to end over HTTP
// (operators add operator/read-only users but never admins, never change
// roles, never remove; read-only users create nothing; the last admin stays).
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
  { username: 'legacy', passwordHash: hash }, // saved before roles existed -> admin
  { username: 'olive', passwordHash: hash, role: 'operator' },
  { username: 'rita', passwordHash: hash, role: 'readonly' },
]));
const express = require('express');
const { sessionMiddleware, requireAuth, login } = require('../lib/auth');
const { accessGuard, requiredRole } = require('../lib/access/policy');
const { buildUsersRoutes } = require('../routes/users');

test('every route has the role the pinned table says', () => {
  const routesDir = path.join(__dirname, '..', 'routes');
  const actual = [];
  for (const file of fs.readdirSync(routesDir).sort()) {
    for (const m of fs.readFileSync(path.join(routesDir, file), 'utf8').matchAll(/router\.(get|post|put|delete)\('([^']+)'/g)) {
      const method = m[1].toUpperCase();
      actual.push(`${method} ${m[2]} ${requiredRole(method, m[2].replace(/:vmid/g, '100').replace(/:[a-zA-Z]+/g, 'x'))}`);
    }
  }
  const expected = fs.readFileSync(path.join(__dirname, 'access-policy.expected.txt'), 'utf8').split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepStrictEqual(actual.sort(), expected);
});

async function startApp(t) {
  const app = express();
  app.use(express.json());
  app.use(sessionMiddleware);
  app.use(accessGuard);
  app.post('/login', login);
  app.use(buildUsersRoutes({ requireAuth }));
  app.post('/api/settings', requireAuth, (req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  return async function as(username) {
    const res = await fetch(`${base}/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'password1' }) });
    assert.strictEqual(res.status, 200, `sign-in as ${username}`);
    const cookie = res.headers.get('set-cookie').split(';')[0];
    return async (method, url, body) => {
      const reply = await fetch(base + url, { method, headers: { cookie, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
      return reply.status;
    };
  };
}

test('roles over HTTP: create, change, remove, and the guard folds case and slashes', async (t) => {
  const as = await startApp(t);
  const admin = await as('legacy');
  const operator = await as('olive');
  const readonly = await as('rita');

  assert.strictEqual(await readonly('POST', '/api/users', { username: 'r2', password: 'password1', role: 'readonly' }), 403);
  assert.strictEqual(await operator('POST', '/api/users', { username: 'x2', password: 'password1' }), 400, 'no role');
  assert.strictEqual(await readonly('GET', '/api/users'), 403);
  assert.strictEqual(await operator('POST', '/api/users', { username: 'a2', password: 'password1', role: 'admin' }), 403);
  assert.strictEqual(await operator('POST', '/api/users', { username: 'o2', password: 'password1', role: 'operator' }), 200);
  assert.strictEqual(await operator('POST', '/api/users', { username: 'r2', password: 'password1', role: 'readonly' }), 200);

  assert.strictEqual(await operator('PUT', '/api/users/r2', { role: 'operator' }), 403, 'operators cannot elevate');
  assert.strictEqual(await operator('PUT', '/api/users/o2', { role: 'readonly' }), 403, 'operators cannot demote');
  assert.strictEqual(await operator('DELETE', '/api/users/r2'), 403);
  assert.strictEqual(await admin('PUT', '/api/users/o2', { role: 'readonly' }), 200);
  assert.strictEqual(await admin('PUT', '/api/users/r2', { role: 'operator' }), 200);
  assert.strictEqual(await admin('DELETE', '/api/users/o2'), 200);

  for (const url of ['/api/settings', '/API/settings', '/api/settings/', '/Api/Settings//']) {
    assert.strictEqual(await operator('POST', url, {}), 403, url);
  }
  assert.strictEqual(await admin('POST', '/API/settings/', {}), 200);
});

test('a role change takes effect on the next request, and the last admin stays', async (t) => {
  const as = await startApp(t);
  const admin = await as('legacy');
  const operator = await as('olive');
  assert.strictEqual(await operator('POST', '/api/users', { username: 'r3', password: 'password1', role: 'readonly' }), 200);
  assert.strictEqual(await admin('PUT', '/api/users/olive', { role: 'readonly' }), 200);
  assert.strictEqual(await operator('POST', '/api/users', { username: 'r4', password: 'password1', role: 'readonly' }), 403);

  assert.strictEqual(await admin('PUT', '/api/users/legacy', { role: 'operator' }), 400, 'not your own role');
  assert.strictEqual(await admin('DELETE', '/api/users/olive'), 200);
  assert.strictEqual(await operator('GET', '/api/me'), 401, 'a removed account is signed out');
  const userStore = require('../lib/user-store');
  assert.throws(() => userStore.setRole('legacy', 'readonly'), /last admin/);
  assert.throws(() => userStore.removeUser('legacy'), /last admin/);
});
