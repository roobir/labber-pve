// Setup wizard end to end against test/fake-pve.js: certificate probe,
// fingerprint-pinned root login, discovery, plan, apply, verification with
// the new token and console password, and what ends up in labber's settings.
// Also: a failure part-way undoes everything this run created, and a changed
// certificate is refused before any password is sent.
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

const ANSWERS = {
  node: 'pve1', userName: 'labber-pve', tokenName: 'labber',
  storage: { mode: 'create', parent: 'Storage', id: 'labber', subfolder: 'labber' },
  templateStorages: ['local-lvm'], templateVmidStart: 100, templateVmidEnd: 299,
};

async function signIn(pve) {
  const host = await pve.listen();
  const cert = await probeCertificate(host);
  assert.equal(cert.trusted, false);
  assert.match(cert.fingerprint, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  const connection = { host, verifyTls: false, fingerprint: cert.fingerprint };
  const { client } = await loginWithPassword({ ...connection, username: 'root@pam', password: 'rootpw' });
  return { client, connection };
}

test('a fresh Proxmox ends up with a scoped user, token and storage, saved in labber', opts, async () => {
  const pve = createFakePve();
  const { client, connection } = await signIn(pve);
  try {
    const env = await discover(client, {});
    assert.equal(env.node, 'pve1', 'the only online node is picked');
    assert.deepEqual(env.templates, [{ vmid: 105, name: 'tpl-f5', storages: ['local-lvm'] }]);
    const plan = buildPlan(env, ANSWERS, { verifyTls: false, configured: false });
    assert.ok(plan.ready, JSON.stringify(plan.checks.filter((c) => c.level === 'block')));

    const outcome = await applyPlan(client, plan, connection);
    assert.ok(outcome.ok, JSON.stringify(outcome.results));
    const s = pve.state;
    assert.ok(s.users['labber-pve@pve'].tokens.labber);
    assert.equal(s.storages.find((x) => x.storage === 'labber').path, '/mnt/pve/Storage/labber');
    const grants = s.acls.map((a) => `${a.path}=${a.roleid}`).sort();
    assert.deepEqual(grants, ['/nodes/pve1=LabberNode', '/sdn/zones/localnetwork=LabberSDN', '/storage/labber=LabberStorage',
      '/storage/local-lvm=LabberStorageUse', '/storage=LabberStorageList', '/vms=LabberVM']);
    assert.ok(!grants.some((g) => g.startsWith('/=')), 'nothing is granted on /');

    const saved = configStore.get();
    assert.equal(saved.tokenId, 'labber-pve@pve!labber');
    assert.equal(saved.tokenSecret, s.users['labber-pve@pve'].tokens.labber);
    assert.equal(saved.pveUsername, 'labber-pve@pve');
    assert.equal(saved.pvePassword, s.users['labber-pve@pve'].password);
    assert.equal(saved.diskStorage, 'labber');
    assert.equal(saved.node, 'pve1');
    assert.equal(saved.host, connection.host);

    // A second run finds everything in place: roles and grants are kept,
    // and the existing token is only replaced when the person says so.
    const again = buildPlan(await discover(client, {}), { ...ANSWERS, storage: { mode: 'existing', id: 'labber' } }, { verifyTls: false, configured: true });
    assert.ok(again.checks.some((c) => c.question === 'rotateToken'));
    assert.ok(again.checks.some((c) => c.question === 'replaceConnection'));
    assert.ok(again.steps.filter((x) => x.type === 'role').every((x) => x.action === 'keep'));
  } finally {
    client.close();
    await pve.close();
  }
});

test('a failure part-way undoes what this run created and saves nothing', opts, async () => {
  const pve = createFakePve({ failOn: { call: 'PUT /access/acl', after: 2 } });
  const { client, connection } = await signIn(pve);
  const before = JSON.stringify(configStore.get());
  try {
    const plan = buildPlan(await discover(client, {}), ANSWERS, { verifyTls: false, configured: true });
    const outcome = await applyPlan(client, { ...plan, ready: true }, connection);
    assert.equal(outcome.ok, false);
    assert.ok(outcome.results.some((r) => r.result === 'failed'));
    assert.ok(!outcome.results.some((r) => r.result === 'undo failed'), JSON.stringify(outcome.results));
    assert.deepEqual(Object.keys(pve.state.users), ['root@pam']);
    assert.deepEqual(pve.state.roles, {});
    assert.deepEqual(pve.state.acls, []);
    assert.ok(!pve.state.storages.some((x) => x.storage === 'labber'));
    assert.equal(JSON.stringify(configStore.get()), before);
  } finally {
    client.close();
    await pve.close();
  }
});

test('a certificate other than the confirmed one is refused before the password is sent', opts, async () => {
  const pve = createFakePve();
  const host = await pve.listen();
  try {
    const wrong = 'AA:'.repeat(31) + 'AA';
    await assert.rejects(loginWithPassword({ host, verifyTls: false, fingerprint: wrong, username: 'root@pam', password: 'rootpw' }), /certificate changed/);
    await assert.rejects(loginWithPassword({ host, verifyTls: false, username: 'root@pam', password: 'rootpw' }), /fingerprint must be confirmed/);
    await assert.rejects(loginWithPassword({ host, verifyTls: true, username: 'root@pam', password: 'rootpw' }), /self.signed|certificate/i);
    assert.equal(pve.state.calls.length, 0);
  } finally {
    await pve.close();
  }
});
