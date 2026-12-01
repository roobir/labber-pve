// The setup wizard re-run end to end against test/fake-pve.js over a labber
// that was set up by hand with PVEAdmin on /: a good run leaves labber on a
// new, scoped token with the old token and the / grants gone and the
// certificate pinned; a run that fails at the token check leaves the old
// token, password, grants and labber settings exactly as they were.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const { createFakePve } = require('./fake-pve');
const { probeCertificate } = require('../lib/setup-wizard/tls-probe');
const { loginWithPassword } = require('../lib/setup-wizard/admin-client');
const { discover } = require('../lib/setup-wizard/discover');
const { buildPlan } = require('../lib/setup-wizard/plan');
const { applyPlan } = require('../lib/setup-wizard/apply');
const configStore = require('../lib/config-store');

let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch (e) { hasOpenssl = false; }
const opts = { skip: hasOpenssl ? false : 'openssl CLI not available for the fake PVE certificate' };

const USER = 'labber-pve@pve';
const ANSWERS = {
  node: 'pve1', storage: { mode: 'existing', id: 'Storage' }, addContentTypes: true,
  replaceConnection: true, rotateToken: true, removeBroadGrants: true,
};

// The old hand-made setup, in Proxmox and in labber.
async function oldSetup(pve) {
  const host = await pve.listen();
  pve.state.users[USER] = { password: 'old-password', tokens: { labber: 'old-secret' }, enable: 1 };
  pve.state.roles.PVEAdmin = 'VM.Allocate,VM.Clone,Sys.Audit,Datastore.AllocateSpace';
  pve.state.acls.push({ path: '/', ugid: USER, roleid: 'PVEAdmin', type: 'user', propagate: 1 });
  configStore.save({ host, node: 'pve1', tokenId: `${USER}!labber`, tokenSecret: 'old-secret', verifyTls: false, pveUsername: USER, pvePassword: 'old-password' });
  const cert = await probeCertificate(host);
  const connection = { host, verifyTls: false, fingerprint: cert.fingerprint };
  const { client } = await loginWithPassword({ ...connection, username: 'root@pam', password: 'rootpw' });
  const ctx = { verifyTls: false, configured: true, configuredTokenId: `${USER}!labber` };
  return { client, connection, plan: buildPlan(await discover(client, {}), ANSWERS, ctx) };
}

test('a re-run moves labber to a new scoped token and removes the old token and the / grant', opts, async () => {
  const pve = createFakePve();
  const { client, connection, plan } = await oldSetup(pve);
  try {
    assert.ok(plan.ready, JSON.stringify(plan.checks.filter((c) => c.level === 'block')));
    const outcome = await applyPlan(client, plan, connection);
    assert.ok(outcome.ok, JSON.stringify(outcome.results));
    const user = pve.state.users[USER];
    assert.deepEqual(Object.keys(user.tokens), ['labber-2']);
    assert.ok(!pve.state.acls.some((a) => a.path === '/'), 'the PVEAdmin grant on / is gone');
    const saved = configStore.get();
    assert.equal(saved.tokenId, `${USER}!labber-2`);
    assert.equal(saved.tokenSecret, user.tokens['labber-2']);
    assert.equal(saved.pvePassword, user.password);
    assert.notEqual(user.password, 'old-password');
    assert.equal(saved.tlsFingerprint, connection.fingerprint);
  } finally {
    client.close();
    await pve.close();
  }
});

test('a re-run that fails at the token check leaves the working connection untouched', opts, async () => {
  // The first GET /access/permissions is discovery; the second, the new token's check, fails.
  const pve = createFakePve({ failOn: { call: 'GET /access/permissions', after: 1 } });
  const { client, connection, plan } = await oldSetup(pve);
  const before = JSON.stringify(configStore.get());
  try {
    const outcome = await applyPlan(client, plan, connection);
    assert.equal(outcome.ok, false);
    assert.ok(!outcome.results.some((r) => r.result === 'undo failed'), JSON.stringify(outcome.results));
    const user = pve.state.users[USER];
    assert.deepEqual(user.tokens, { labber: 'old-secret' }, 'old token kept, new one deleted');
    assert.equal(user.password, 'old-password', 'console password not touched yet');
    assert.ok(pve.state.acls.some((a) => a.path === '/' && a.ugid === USER && a.roleid === 'PVEAdmin'), '/ grant put back');
    assert.equal(JSON.stringify(configStore.get()), before);
  } finally {
    client.close();
    await pve.close();
  }
});
