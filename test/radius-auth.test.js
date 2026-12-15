// RADIUS sign-in (lib/access/radius-auth.js + lib/radius/*) against an
// in-process fake server: role mapping, rejects, Blast-RADIUS refusals,
// wrong secret, failover, and the local-fallback modes of authenticate().
const test = require('node:test');
const assert = require('node:assert');
const bcrypt = require('bcryptjs');
const { freshLabsDir } = require('./helpers');

freshLabsDir();
process.env.DASHBOARD_USERNAME = 'breakglass';
process.env.DASHBOARD_PASSWORD_HASH = bcrypt.hashSync('local-pw', 4);
const { startFakeRadius } = require('./fake-radius');
const radiusAuth = require('../lib/access/radius-auth');
const authConfig = require('../lib/access/auth-config');
const { authenticate } = require('../lib/access/authenticate');

const CLASS = 25;
const users = {
  ops: { password: 'pw-ops', reply: [[CLASS, 'labber-operator']] },
  both: { password: 'pw-both', reply: [[CLASS, 'labber-readonly'], [CLASS, 'labber-admin']] },
  norole: { password: 'pw-x', reply: [[CLASS, 'something-else']] },
  breakglass: { password: 'radius-pw', reply: [[CLASS, 'labber-readonly']] },
};
const settings = (server, extra = {}) => ({ ...authConfig.get().radius, enabled: true, servers: server, secret: 'testing123', timeoutSeconds: 1, ...extra });

test('Access-Accept with Class labber-operator signs in as operator, password hidden on the wire', async (t) => {
  const fake = await startFakeRadius({ users });
  t.after(fake.close);
  const result = await radiusAuth.authenticate(settings(fake.server), 'ops', 'pw-ops');
  assert.deepStrictEqual([result.ok, result.role], [true, 'operator']);
  assert.deepStrictEqual(fake.requests[0], { username: 'ops', password: 'pw-ops', nasIdentifier: 'labber-pve', hasMac: true });
});

test('several role values: the highest wins; no matching value is a refusal', async (t) => {
  const fake = await startFakeRadius({ users });
  t.after(fake.close);
  assert.strictEqual((await radiusAuth.authenticate(settings(fake.server), 'both', 'pw-both')).role, 'admin');
  const none = await radiusAuth.authenticate(settings(fake.server), 'norole', 'pw-x');
  assert.strictEqual(none.ok, false);
  assert.match(none.reason, /without a role/);
});

test('a reject, a wrong secret and a reply without Message-Authenticator are all refusals', async (t) => {
  const fake = await startFakeRadius({ users });
  const bare = await startFakeRadius({ users, omitMessageAuthenticator: true });
  t.after(() => { fake.close(); bare.close(); });
  assert.match((await radiusAuth.authenticate(settings(fake.server), 'ops', 'nope')).reason, /Access-reject: Access denied/);
  assert.match((await radiusAuth.authenticate(settings(fake.server, { secret: 'wrong' }), 'ops', 'pw-ops')).reason, /shared secret/);
  assert.match((await radiusAuth.authenticate(settings(bare.server), 'ops', 'pw-ops')).reason, /Blast-RADIUS/);
});

test('a silent first server fails over to the second', async (t) => {
  const dead = await startFakeRadius({ users, silent: true });
  const live = await startFakeRadius({ users });
  t.after(() => { dead.close(); live.close(); });
  const result = await radiusAuth.authenticate(settings(`${dead.server}, ${live.server}`), 'ops', 'pw-ops');
  assert.deepStrictEqual([result.ok, result.server], [true, live.server]);
});

test('local fallback: always / unreachable / off', async (t) => {
  const live = await startFakeRadius({ users });
  const dead = await startFakeRadius({ users, silent: true });
  t.after(() => { live.close(); dead.close(); });
  const use = (server, localFallback) => authConfig.save({ radius: { ...settings(server), localFallback } });

  use(live.server, 'always');
  assert.deepStrictEqual(await pick('breakglass', 'radius-pw'), [true, 'radius', 'readonly']);
  assert.deepStrictEqual(await pick('breakglass', 'local-pw'), [true, 'local-fallback', 'admin']);

  use(live.server, 'unreachable');
  assert.deepStrictEqual(await pick('breakglass', 'local-pw'), [false, 'radius', undefined]);
  use(dead.server, 'unreachable');
  assert.deepStrictEqual(await pick('breakglass', 'local-pw'), [true, 'local-fallback', 'admin']);

  use(dead.server, 'off');
  const offline = await authenticate('breakglass', 'local-pw');
  assert.deepStrictEqual([offline.ok, offline.unreachable], [false, true]);

  authConfig.save({ radius: { ...settings(live.server), enabled: false } });
  assert.deepStrictEqual(await pick('breakglass', 'local-pw'), [true, 'local', 'admin']);
});

async function pick(username, password) {
  const r = await authenticate(username, password);
  return [r.ok, r.source, r.role];
}

test('settings never return the secret and refuse duplicate role values', () => {
  assert.strictEqual(authConfig.getSafe().radius.secret, authConfig.SECRET_MASK);
  assert.throws(() => authConfig.resolve({ radius: { roleValues: { admin: 'x', operator: 'x', readonly: 'y' } } }), /its own value/);
  assert.throws(() => authConfig.resolve({ radius: { enabled: true, servers: '', secret: 's' } }), /at least one/);
});

test('turning RADIUS off ends RADIUS sessions; an over-long password is a refusal, not an outage', async () => {
  const { roleOf } = require('../lib/access/session-role');
  const session = { session: { username: 'ops', authSource: 'radius', role: 'operator' } };
  authConfig.save({ radius: { ...settings('127.0.0.1:1812'), enabled: true } });
  assert.strictEqual(roleOf(session), 'operator');
  authConfig.save({ radius: { ...settings('127.0.0.1:1812'), enabled: false } });
  assert.strictEqual(roleOf(session), null);
  const long = await radiusAuth.authenticate(settings('127.0.0.1:1812'), 'ops', 'x'.repeat(129));
  assert.deepStrictEqual([long.ok, Boolean(long.unreachable)], [false, false]);
});
