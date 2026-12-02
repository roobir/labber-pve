// Setup-wizard verify mode as a validator for a setup that was NOT made by
// the wizard (test/fake-pve.js): a hand-made token with one broad role on /
// that covers everything labber needs is reported as working (warnings about
// the layout, no failures), while the PVE 9 trap -- PVEAdmin, which lacks
// Sys.Modify -- fails on exactly that permission. Either way verify only reads.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const { createFakePve } = require('./fake-pve');
const { probeCertificate } = require('../lib/setup-wizard/tls-probe');
const { loginWithPassword } = require('../lib/setup-wizard/admin-client');
const { verifySetup } = require('../lib/setup-wizard/verify');
const configStore = require('../lib/config-store');

let hasOpenssl = true;
try { execFileSync('openssl', ['version'], { stdio: 'ignore' }); } catch (e) { hasOpenssl = false; }
const opts = { skip: hasOpenssl ? false : 'openssl CLI not available for the fake PVE certificate' };

const USER = 'labber-pve@pve';
const EVERYTHING = 'VM.Allocate,VM.Audit,VM.Clone,VM.Console,VM.PowerMgmt,VM.Config.CDROM,VM.Config.CPU,VM.Config.Cloudinit,VM.Config.Disk,'
  + 'VM.Config.HWType,VM.Config.Memory,VM.Config.Network,VM.Config.Options,VM.GuestAgent.Audit,Sys.Audit,Sys.Modify,SDN.Use,'
  + 'Datastore.Allocate,Datastore.AllocateSpace,Datastore.AllocateTemplate,Datastore.Audit';
const lines = (report, level) => report.sections.flatMap((s) => s.checks.filter((c) => c.level === level).map((c) => `${s.title}: ${c.message}`));

// The old hand-made way: one role on / for labber's user, its token, no wizard roles.
async function handMade(privs) {
  const pve = createFakePve();
  const host = await pve.listen();
  const cert = await probeCertificate(host);
  pve.state.users[USER] = { password: 'console-pw', tokens: { 'labber-pve-token': 'hand-secret' }, enable: 1 };
  pve.state.roles.HandMade = privs;
  pve.state.acls.push({ path: '/', ugid: USER, roleid: 'HandMade', type: 'user', propagate: 1 });
  configStore.save({ host, node: 'pve1', tokenId: `${USER}!labber-pve-token`, tokenSecret: 'hand-secret', verifyTls: false, tlsFingerprint: cert.fingerprint,
    diskStorage: 'Storage', pveUsername: USER, pvePassword: 'console-pw', templates: { f5_bigip_ve: '105' } });
  const { client } = await loginWithPassword({ host, verifyTls: false, fingerprint: cert.fingerprint, username: 'root@pam', password: 'rootpw' });
  pve.state.calls.length = 0;
  return { pve, client, wizardSession: { client, info: { host } } };
}

test('a working hand-made setup is reported as working, with the layout differences as warnings', opts, async () => {
  const { pve, client, wizardSession } = await handMade(EVERYTHING);
  try {
    const report = await verifySetup(wizardSession);
    assert.equal(report.totals.fail, 0, lines(report, 'fail').join('\n'));
    assert.equal(report.totals.status, 'warn');
    assert.ok(lines(report, 'info').some((l) => /^Roles: .*has every permission it needs through other grants/.test(l)));
    assert.ok(lines(report, 'warn').some((l) => /Role LabberVM is missing/.test(l)));
    assert.ok(lines(report, 'warn').some((l) => /HandMade for labber-pve@pve on \//.test(l)), 'the broad grant is still pointed out');
    assert.ok(lines(report, 'ok').some((l) => /token holds every permission/.test(l)));
    assert.ok(lines(report, 'ok').some((l) => /Template 105 tpl-f5 \(f5_bigip_ve default\)/.test(l)));
    assert.deepEqual(pve.state.calls.filter((c) => !c.startsWith('GET ')), [], 'verify only reads');
  } finally {
    client.close();
    await pve.close();
  }
});

test('the PVE 9 trap -- a broad role without Sys.Modify -- fails on exactly that', opts, async () => {
  const { pve, client, wizardSession } = await handMade(EVERYTHING.replace(',Sys.Modify', ''));
  try {
    const report = await verifySetup(wizardSession);
    const fails = lines(report, 'fail').join('\n');
    assert.match(fails, /effective permissions lack Sys.Modify on \/nodes\/pve1$/m);
    assert.match(fails, /Role LabberVM is missing/, 'not softened: labber does not fully work');
    assert.ok(!lines(report, 'info').some((l) => /through other grants/.test(l)));
  } finally {
    client.close();
    await pve.close();
  }
});
