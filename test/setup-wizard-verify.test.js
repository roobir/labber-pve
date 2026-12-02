// Setup-wizard verify mode end to end against test/fake-pve.js: after a real
// wizard run the report is all green; drift made by hand in Proxmox (a role
// losing a privilege, a removed grant, a deleted token, a broad grant on /)
// shows up as fail / warn; and verify itself only reads -- Proxmox sees no
// call that changes anything and labber's settings stay the same.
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
const { verifySetup } = require('../lib/setup-wizard/verify');
const configStore = require('../lib/config-store');

let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch (e) { hasOpenssl = false; }
const opts = { skip: hasOpenssl ? false : 'openssl CLI not available for the fake PVE certificate' };

const ANSWERS = {
  node: 'pve1', userName: 'labber-pve', tokenName: 'labber',
  storage: { mode: 'create', parent: 'Storage', id: 'labber', subfolder: 'labber' },
  templateStorages: ['local-lvm'], templateVmidStart: 100, templateVmidEnd: 299,
};

const lines = (report, level) => report.sections.flatMap((s) => s.checks.filter((c) => c.level === level).map((c) => `${s.title}: ${c.message}`));

async function setUp() {
  const pve = createFakePve();
  const host = await pve.listen();
  const cert = await probeCertificate(host);
  const connection = { host, verifyTls: false, fingerprint: cert.fingerprint };
  const { client } = await loginWithPassword({ ...connection, username: 'root@pam', password: 'rootpw' });
  const outcome = await applyPlan(client, buildPlan(await discover(client, {}), ANSWERS, { verifyTls: false, configured: false }), connection);
  assert.ok(outcome.ok, JSON.stringify(outcome.results));
  return { pve, client, wizardSession: { client, info: { host } } };
}

test('right after the wizard, verify finds everything in place and changes nothing', opts, async () => {
  const { pve, client, wizardSession } = await setUp();
  try {
    const settingsBefore = JSON.stringify(configStore.get());
    const stateBefore = JSON.stringify({ ...pve.state, calls: [] });
    pve.state.calls.length = 0;

    const report = await verifySetup(wizardSession);
    assert.equal(report.totals.status, 'ok', JSON.stringify([...lines(report, 'fail'), ...lines(report, 'warn')]));
    assert.equal(report.totals.fail, 0);
    assert.deepEqual(report.sections.map((s) => s.title), ['Connection saved in labber', 'This Proxmox', 'Labber account', 'Roles', 'Grants', 'Golden templates', 'Labber\'s own sign-in']);
    assert.ok(lines(report, 'ok').some((l) => /token holds every permission/.test(l)));
    assert.ok(lines(report, 'ok').some((l) => /console account labber-pve@pve signs in/.test(l)));

    // fake-pve records every authenticated call; logins (POST /access/ticket) are not changes.
    assert.deepEqual(pve.state.calls.filter((c) => !c.startsWith('GET ')), []);
    assert.equal(JSON.stringify({ ...pve.state, calls: [] }), stateBefore);
    assert.equal(JSON.stringify(configStore.get()), settingsBefore);
    assert.ok(!JSON.stringify(report).includes(configStore.get().tokenSecret), 'no secret in the report');
  } finally {
    client.close();
    await pve.close();
  }
});

test('drift made by hand in Proxmox is reported', opts, async () => {
  const { pve, client, wizardSession } = await setUp();
  try {
    const s = pve.state;
    s.roles.LabberNode = 'Sys.Audit';
    s.roles.LabberVM += ',Sys.PowerMgmt';
    s.acls = s.acls.filter((a) => a.path !== '/storage/local-lvm');
    s.acls.push({ path: '/', ugid: 'labber-pve@pve', roleid: 'PVEAdmin', type: 'user', propagate: 1 });
    s.users['labber-pve@pve'].tokens.spare = 'x';
    s.pendingNetwork = true;
    configStore.saveTemplateVersion('f5_bigip_ve', '17.1', '105'); // its disk is on local-lvm

    const report = await verifySetup(wizardSession);
    assert.equal(report.totals.status, 'fail');
    const fails = lines(report, 'fail').join('\n');
    assert.match(fails, /Role LabberNode lacks Sys.Modify/);
    assert.match(fails, /lack Sys.Modify on \/nodes\/pve1/);
    assert.match(fails, /Template 105 tpl-f5 \(f5_bigip_ve default, f5_bigip_ve 17.1\) lives on local-lvm/);
    const warns = lines(report, 'warn').join('\n');
    assert.match(warns, /LabberVM has more than labber needs: Sys.PowerMgmt/);
    assert.match(warns, /PVEAdmin for labber-pve@pve on \//);
    assert.match(warns, /saved but not applied/, 'a risk for the next bridge, not a fault');
    assert.ok(lines(report, 'info').some((l) => /labber-pve@pve!spare/.test(l)));

    delete s.users['labber-pve@pve'].tokens.labber;
    const gone = await verifySetup(wizardSession);
    assert.match(lines(gone, 'fail').join('\n'), /no longer exists in Proxmox[\s\S]*saved token can't sign in/);
  } finally {
    client.close();
    await pve.close();
  }
});

test('signed in to another Proxmox than labber uses, verify compares nothing', opts, async () => {
  const { pve, client } = await setUp();
  try {
    pve.state.calls.length = 0;
    const report = await verifySetup({ client, info: { host: 'https://other.example:8006' } });
    assert.equal(report.sections.length, 1);
    assert.match(lines(report, 'fail')[0], /Sign in to https:\/\/127\.0\.0\.1:\d+ to verify it/);
    assert.deepEqual(pve.state.calls, []);
  } finally {
    client.close();
    await pve.close();
  }
});
