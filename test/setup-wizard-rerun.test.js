// The setup wizard run again over an existing labber account (no Proxmox):
// grants on / held by the account or its tokens are pointed out and can be
// removed, the token labber uses today is replaced by a new one and deleted
// only after the save, an existing user's console password changes only after
// the new token passed its check, and the certificate probe has a budget.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan } = require('../lib/setup-wizard/plan');
const session = require('../lib/setup-wizard/session');

const ADMIN = ['Permissions.Modify', 'User.Modify', 'Realm.AllocateUser', 'Sys.Audit', 'Datastore.Allocate'];
const USER = 'labber-pve@pve';

// A labber that was set up by hand the old way: PVEAdmin on / for the user
// and its token, and labber using token labber-2.
const env = () => ({
  version: { version: '9.2.1', release: '9.2' },
  nodes: [{ node: 'pve1', status: 'online' }],
  cluster: null,
  node: 'pve1',
  realms: ['pam', 'pve'],
  knownPrivileges: ['VM.Allocate', 'VM.Clone', 'Sys.Audit', 'Sys.Modify', 'SDN.Use', 'Datastore.Audit'],
  admin: { identity: 'root@pam', isToken: false, privileges: ADMIN },
  users: { [USER]: { tokens: ['labber', 'labber-2'], enable: 1 } },
  roles: {},
  acls: [
    { path: '/', type: 'user', ugid: USER, roleid: 'PVEAdmin', propagate: 1 },
    { path: '/', type: 'token', ugid: `${USER}!labber-2`, roleid: 'PVEAdmin', propagate: 1 },
    { path: '/', type: 'user', ugid: 'someone@pam', roleid: 'Administrator', propagate: 1 },
  ],
  storages: [{ storage: 'labber', type: 'dir', path: '/mnt/labber', content: 'images,import,iso', shared: false, active: true, avail: 400 * 1024 ** 3 }],
  guests: [], templates: [], pendingNetworkChanges: false,
});
const ctx = { verifyTls: false, configured: true, configuredTokenId: `${USER}!labber-2` };
const answers = (extra = {}) => ({ node: 'pve1', storage: { mode: 'existing', id: 'labber' }, replaceConnection: true, rotateToken: true, ...extra });
const byType = (plan, type) => plan.steps.filter((s) => s.type === type);

test('grants on / held by the reused account or its tokens are flagged, and removed only when ticked', () => {
  const kept = buildPlan(env(), answers(), ctx);
  const warning = kept.checks.find((c) => c.id === 'broad-grant');
  assert.equal(warning.level, 'warn');
  assert.match(warning.message, /PVEAdmin for labber-pve@pve, PVEAdmin for labber-pve@pve!labber-2/);
  assert.doesNotMatch(warning.message, /someone@pam/, 'other accounts are not labber\'s to change');
  assert.deepEqual(byType(kept, 'acl-remove'), []);

  const removed = buildPlan(env(), answers({ removeBroadGrants: true }), ctx);
  assert.deepEqual(byType(removed, 'acl-remove').map((s) => `${s.kind}:${s.ugid}:${s.roleid}`),
    [`user:${USER}:PVEAdmin`, `token:${USER}!labber-2:PVEAdmin`]);
  assert.equal(removed.checks.find((c) => c.id === 'broad-grant').level, 'info');
  assert.notEqual(kept.digest, removed.digest);
});

test('the token in use and the named one are replaced by a new token, deleted after the save', () => {
  const plan = buildPlan(env(), answers(), ctx);
  assert.equal(plan.tokenId, `${USER}!labber-3`, 'first free name after labber and labber-2');
  assert.deepEqual(byType(plan, 'token-retire').map((s) => s.tokenName), ['labber', 'labber-2']);
  const order = plan.steps.map((s) => s.type);
  assert.ok(order.indexOf('save') < order.indexOf('token-retire'));

  const unanswered = buildPlan(env(), answers({ rotateToken: false }), ctx);
  const block = unanswered.checks.find((c) => c.question === 'rotateToken');
  assert.match(block.message, /labber-pve@pve!labber, labber-pve@pve!labber-2 exists/);

  // Labber pointed at another Proxmox: its current token there is not this one.
  const elsewhere = buildPlan(env(), answers(), { ...ctx, configuredTokenId: '' });
  assert.deepEqual(byType(elsewhere, 'token-retire').map((s) => s.tokenName), ['labber']);
});

test('an existing user\'s console password changes only after the new token passed its check', () => {
  const order = buildPlan(env(), answers(), ctx).steps.map((s) => s.type);
  assert.ok(order.indexOf('verify-token') < order.indexOf('console-password'));
  assert.ok(order.indexOf('console-password') < order.indexOf('verify-console'));
  assert.ok(order.indexOf('verify-console') < order.indexOf('save'));
  const keep = buildPlan(env(), answers({ consoleAccess: 'keep' }), ctx).steps.map((s) => s.type);
  assert.ok(!keep.includes('console-password') && !keep.includes('verify-console'));
});

test('certificate probes have their own budget', () => {
  session.resetForTests();
  for (let i = 0; i < 30; i++) session.assertProbeAllowed();
  assert.throws(() => session.assertProbeAllowed(), (err) => err.status === 429);
  session.resetForTests();
});
