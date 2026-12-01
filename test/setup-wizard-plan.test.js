// The setup wizard's plan and checks, against hand-made environments (no
// Proxmox): what blocks, what asks a question, how PVE 8 vs 9 privilege
// names resolve, and that the session protections hold (one owner, a hard
// lifetime, a failed-login budget).
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPlan } = require('../lib/setup-wizard/plan');
const { resolveRole } = require('../lib/setup-wizard/privileges');
const session = require('../lib/setup-wizard/session');
const { parseHost } = require('../lib/setup-wizard/tls-probe');

const ADMIN = ['Permissions.Modify', 'User.Modify', 'Realm.AllocateUser', 'Sys.Audit', 'Datastore.Allocate'];

function env(overrides = {}) {
  return {
    version: { version: '9.2.1', release: '9.2' },
    nodes: [{ node: 'pve1', status: 'online' }],
    cluster: null,
    node: 'pve1',
    realms: ['pam', 'pve'],
    knownPrivileges: ['VM.Allocate', 'VM.Audit', 'VM.Clone', 'VM.GuestAgent.Audit', 'Sys.Audit', 'Sys.Modify', 'SDN.Use', 'Datastore.Audit'],
    admin: { identity: 'root@pam', isToken: false, privileges: ADMIN },
    users: {}, roles: {}, acls: [],
    storages: [{ storage: 'labber', type: 'dir', path: '/mnt/labber', content: 'images,import,iso', shared: false, active: true, avail: 400 * 1024 ** 3 }],
    guests: [], templates: [], pendingNetworkChanges: false,
    ...overrides,
  };
}
const answers = (extra = {}) => ({ node: 'pve1', storage: { mode: 'existing', id: 'labber' }, ...extra });
const blocks = (plan) => plan.checks.filter((c) => c.level === 'block').map((c) => c.question || c.id);

test('a clean single node is ready with the defaults', () => {
  const plan = buildPlan(env(), answers(), { verifyTls: true, configured: false });
  assert.deepEqual(blocks(plan), []);
  assert.equal(plan.tokenId, 'labber-pve@pve!labber');
  assert.ok(plan.steps.every((s) => !(s.type === 'acl' && s.path === '/')));
});

test('environment-specific questions block until answered', () => {
  const e = env({
    pendingNetworkChanges: true,
    users: { 'labber-pve@pve': { tokens: ['labber'], enable: 1 } },
    storages: [{ storage: 'labber', type: 'dir', path: '/mnt/labber', content: 'backup', shared: false, active: true, avail: null }],
  });
  const open = buildPlan(e, answers(), { verifyTls: true, configured: true });
  assert.deepEqual(blocks(open).sort(), ['acknowledgePendingNetwork', 'addContentTypes', 'replaceConnection', 'rotateToken']);
  const answered = buildPlan(e, answers({ acknowledgePendingNetwork: true, addContentTypes: true, replaceConnection: true, rotateToken: true }), { verifyTls: true, configured: true });
  assert.deepEqual(blocks(answered), []);
  // The existing token is never reused: a new one under a free name, the old
  // one deleted only after the save.
  assert.equal(answered.tokenId, 'labber-pve@pve!labber-2');
  const types = answered.steps.map((s) => s.type);
  assert.ok(types.indexOf('token-retire') > types.indexOf('save'));
  assert.equal(answered.steps.find((s) => s.type === 'token-retire').tokenId, 'labber-pve@pve!labber');
  assert.equal(answered.steps.find((s) => s.type === 'storage-content').content, 'backup,images,import,iso');
});

test('hard stops: weak admin, offline node, lost quorum, root as the user, VMID overlap, taken storage id', () => {
  const weak = buildPlan(env({ admin: { identity: 'ops@pve', isToken: false, privileges: ['Sys.Audit'] } }), answers(), { verifyTls: true });
  assert.ok(blocks(weak).includes('admin'));
  assert.ok(blocks(buildPlan(env({ nodes: [{ node: 'pve1', status: 'offline' }] }), answers(), { verifyTls: true })).includes('node'));
  assert.ok(blocks(buildPlan(env({ cluster: { name: 'c', quorate: false, nodes: 3 } }), answers(), { verifyTls: true })).includes('cluster'));
  assert.ok(blocks(buildPlan(env(), answers({ userName: 'root' }), { verifyTls: true })).includes('userName'));
  assert.ok(blocks(buildPlan(env(), answers({ templateVmidStart: 8000, templateVmidEnd: 9100 }), { verifyTls: true })).includes('templateVmid'));
  const taken = buildPlan(env(), answers({ storage: { mode: 'create', id: 'LABBER', parent: 'labber', subfolder: 'x' } }), { verifyTls: true });
  assert.ok(blocks(taken).includes('storage'));
});

test('a token admin cannot set an existing user\'s console password', () => {
  const e = env({ admin: { identity: 'root@pam!setup', isToken: true, privileges: ADMIN }, users: { 'labber-pve@pve': { tokens: [], enable: 1 } } });
  assert.ok(blocks(buildPlan(e, answers(), { verifyTls: true })).includes('consoleAccess'));
  assert.deepEqual(blocks(buildPlan(e, answers({ consoleAccess: 'keep' }), { verifyTls: true })), []);
});

test('old over-broad labber grants are pointed out, not removed', () => {
  const e = env({ acls: [{ path: '/', type: 'user', ugid: 'labber-pve@pam', roleid: 'Administrator' }] });
  const plan = buildPlan(e, answers(), { verifyTls: true });
  assert.ok(plan.checks.some((c) => c.id === 'old-grant' && c.level === 'warn'));
  assert.ok(!plan.steps.some((s) => s.summary.includes('labber-pve@pam')));
});

test('privilege names resolve per Proxmox version', () => {
  assert.match(resolveRole('LabberVM', ['VM.GuestAgent.Audit', 'VM.Monitor']).privs, /VM\.GuestAgent\.Audit/);
  assert.match(resolveRole('LabberVM', ['VM.Monitor']).privs, /VM\.Monitor/);
  assert.deepEqual(resolveRole('LabberSDN', []).missing, ['SDN.Use']);
});

test('the plan digest changes when the answers change', () => {
  const a = buildPlan(env(), answers(), { verifyTls: true });
  const b = buildPlan(env(), answers({ tokenName: 'other' }), { verifyTls: true });
  assert.notEqual(a.digest, b.digest);
  assert.equal(a.digest, buildPlan(env(), answers(), { verifyTls: true }).digest);
});

test('session: one owner, failed-login budget, plain http refused', () => {
  session.resetForTests();
  let closed = 0;
  session.begin('alice', { close: () => { closed++; } }, { host: 'https://x' });
  assert.throws(() => session.require('bob'), /in use by alice/);
  assert.throws(() => session.assertFree('bob'), (err) => err.status === 409);
  assert.equal(session.require('alice').owner, 'alice');
  session.end();
  assert.equal(closed, 1, 'ending the session closes the admin client');
  assert.throws(() => session.require('alice'), (err) => err.status === 401);
  for (let i = 0; i < 5; i++) session.recordFailure();
  assert.throws(() => session.assertLoginAllowed(), (err) => err.status === 429);
  session.resetForTests();
  assert.throws(() => parseHost('http://10.0.0.1:8006'), /https/);
  assert.equal(parseHost('https://proxmox.example').port, 443, 'no port = 443, like every later call to that URL');
  assert.equal(parseHost('https://10.0.0.1:8006').port, 8006);
  assert.throws(() => parseHost('https://root:pw@10.0.0.1:8006'), /not in the URL/);
});
