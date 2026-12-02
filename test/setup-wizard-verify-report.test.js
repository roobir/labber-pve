// The setup-wizard verify report without a Proxmox (verify-report.js and
// verify-expected.js): nothing to compare when labber is not configured or
// its saved host is unusable, a missing disk storage, an unpinned
// self-signed certificate, and how the totals decide the overall status.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport } = require('../lib/setup-wizard/verify-report');
const { permissionGaps, expectedSetup } = require('../lib/setup-wizard/verify-expected');

const HOST = 'https://pve.test:8006';
const PRIVS = ['VM.Allocate', 'VM.Audit', 'VM.Clone', 'Sys.Audit', 'Sys.Modify', 'Datastore.Audit', 'Datastore.AllocateSpace'];
const env = {
  version: { version: '9.2.1', release: '9.2' }, nodes: [{ node: 'pve1', status: 'online' }], cluster: null, node: 'pve1',
  realms: ['pam', 'pve'], knownPrivileges: PRIVS, admin: { identity: 'root@pam', isToken: false, privileges: [] },
  users: { 'labber-pve@pve': { tokens: ['labber'], enable: 1 } }, roles: {}, acls: [],
  storages: [{ storage: 'labber', type: 'dir', path: '/mnt/labber', content: 'images,import,iso', active: true, avail: 400 * 1024 ** 3 }],
  guests: [], templates: [], pendingNetworkChanges: false,
};
const config = { host: HOST, node: 'pve1', tokenId: 'labber-pve@pve!labber', diskStorage: 'labber', verifyTls: false, tlsFingerprint: '', templateVmidStart: 100, templateVmidEnd: 299 };
const live = { token: { ok: true, perms: {} }, console: { skipped: true } };
const levels = (report, level) => report.sections.flatMap((s) => s.checks.filter((c) => c.level === level).map((c) => c.message));

test('an unconfigured labber has nothing to verify', () => {
  const report = buildReport({ env: null, config: {}, live: null, sessionHost: HOST, configured: false });
  assert.equal(report.totals.status, 'fail');
  assert.match(levels(report, 'fail')[0], /no Proxmox connection yet/);
});

test('a saved host that is not https is reported, not thrown', () => {
  const report = buildReport({ env: null, config: { ...config, host: 'http://pve.test:8006' }, live: null, sessionHost: HOST, configured: true });
  assert.match(levels(report, 'fail')[0], /can't be verified here: .*https/);
});

test('missing roles, grants and an unpinned certificate fail or warn; nothing is ok by accident', () => {
  const report = buildReport({ env, config, live, sessionHost: HOST, configured: true });
  assert.equal(report.totals.status, 'fail');
  assert.ok(levels(report, 'fail').includes('Role LabberVM is missing'));
  assert.ok(levels(report, 'fail').includes('LabberNode on /nodes/pve1 is not granted to labber-pve@pve'));
  assert.ok(levels(report, 'warn').some((m) => /no fingerprint is pinned/.test(m)));
  assert.ok(levels(report, 'info').some((m) => /No console account/.test(m)));
});

test('without a disk storage the grants cannot be checked', () => {
  const report = buildReport({ env, config: { ...config, diskStorage: '' }, live, sessionHost: HOST, configured: true });
  assert.ok(levels(report, 'fail').some((m) => /No disk storage is saved/.test(m)));
});

test('permission gaps are listed per path, and a token\'s own grants do not count as the user\'s', () => {
  const withTokenGrant = { ...env, acls: [{ path: '/storage', ugid: 'labber-pve@pve!labber', roleid: 'LabberStorageAdmin', type: 'token', propagate: 1 }] };
  const expected = expectedSetup(withTokenGrant, config);
  assert.ok(expected.acls.some((a) => a.path === '/storage' && a.role === 'LabberStorageList'));
  const gaps = permissionGaps({ '/vms': { 'VM.Allocate': 1, 'VM.Audit': 1, 'VM.Clone': 1 } }, env, expected);
  assert.ok(!gaps.some((g) => g.endsWith('on /vms')));
  assert.ok(gaps.includes('Sys.Audit, Sys.Modify on /nodes/pve1'));
});

test('configured templates: missing, not a template, unreachable storage; other templates are ignored', () => {
  const { configuredTemplates, templateChecks } = require('../lib/setup-wizard/verify-templates');
  const node = {
    ...env,
    guests: [{ vmid: 105, name: 'tpl-f5', type: 'qemu', template: true }, { vmid: 120, name: 'pa-vm', type: 'qemu', template: false }, { vmid: 130, name: 'someone-elses', type: 'qemu', template: true }],
    templates: [{ vmid: 105, name: 'tpl-f5', storages: ['local-lvm'] }, { vmid: 130, name: 'someone-elses', storages: ['nas'] }],
  };
  const saved = { templates: { f5_bigip_ve: '105', paloalto_panos: '120' }, templateVersions: { checkpoint_gaia: { r82: '999' } } };
  const found = [];
  templateChecks(configuredTemplates(node, saved), node, { '/storage/local-lvm': {} }, (level, id, message) => found.push(`${level}: ${message}`));
  assert.equal(found.length, 3, 'template 130 is not labber\'s and is not checked');
  assert.match(found[0], /^fail: Template 105 tpl-f5 \(f5_bigip_ve default\) lives on local-lvm, where labber's token can't allocate space/);
  assert.match(found[1], /^fail: Template 120 pa-vm .* is a VM, not a template/);
  assert.match(found[2], /^fail: Template 999 \(checkpoint_gaia r82\) is not on node pve1/);
  const none = [];
  templateChecks([], node, {}, (level, id, message) => none.push(level));
  assert.deepEqual(none, ['info']);
});
