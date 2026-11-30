// Migration dry run: the plan keeps MAC/model, predicts the new address, and
// refuses when a pin in the lab file disagrees with the live VM.
const { freshLabsDir } = require('./helpers');

const dir = freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const yaml = require('js-yaml');
const pve = require('../lib/proxmox-client');
const mgmtSettings = require('../lib/mgmt-net/settings');
const migrate = require('../lib/mgmt-net/migrate');

const LIVE = { net0: 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr0,firewall=0', smbios1: 'uuid=11111111-2222-3333-4444-555555555555' };
pve.getVmConfig = async () => LIVE;

function writeLab(nodeExtra = {}) {
  const topo = {
    nodes: { f5: { kind: 'f5_bigip_ve', mgmtIp: '10.20.30.77', ...nodeExtra } },
    links: [{ name: 'mgmt', external: true, bridge: 'vmbr0', endpoints: [{ node: 'f5', interface: 'net0' }] }],
  };
  fs.writeFileSync(path.join(dir, 'demo.lab.yml'), yaml.dump(topo));
  fs.writeFileSync(path.join(dir, '.state', 'demo.lab.yml.json'), JSON.stringify({ nodes: { f5: { vmid: 9100, kind: 'f5_bigip_ve', mgmtIp: '10.20.30.77' } }, bridges: {} }));
}

test.before(() => {
  mgmtSettings.save({
    enabled: true,
    upstream: { bridge: 'vmbr0', ip: '10.20.30.250', prefix: 24, gateway: '10.20.30.1' },
    lab: { bridge: 'vmbr9999', ip: '10.99.0.1', prefix: 20 },
    labberSources: ['192.168.20.0/24'],
    forwards: { enabled: true, services: [22, 443, 80], allowedSources: ['10.20.30.0/24'] },
  });
  mgmtSettings.setGateway({ vmid: 8999, hostKey: 'ssh-ed25519 AAAA', phase: 'ready' });
});

test('plan: same MAC and model, new bridge, predicted address and forwards', async () => {
  writeLab();
  const plan = await migrate.plan('demo.lab.yml', 'mgmt', 'live');
  assert.equal(plan.endpoints.length, 1);
  const ep = plan.endpoints[0];
  assert.deepEqual([ep.mac, ep.model, ep.fromBridge, ep.toBridge], ['BC:24:11:AA:BB:CC', 'virtio', 'vmbr0', 'vmbr9999']);
  assert.deepEqual([ep.oldIp, ep.newIp], ['10.20.30.77', '10.99.0.10']);
  assert.deepEqual(ep.forwards, { 22: 20010, 443: 30010, 80: 40010 });
  assert.equal(ep.uuid, '11111111-2222-3333-4444-555555555555');
  assert.equal(ep.macPinned, false);
  assert.match(plan.notes[0], /^WARNING: F5 BIG-IP VE \(f5\) does not ask DHCP again when its link flaps/, 'live mode on an F5 is flagged');
  const restart = await migrate.plan('demo.lab.yml', 'mgmt', 'restart');
  assert.ok(!restart.notes.some((n) => n.startsWith('WARNING')));
});

test('a pinned MAC that differs from the VM stops the migration', async () => {
  writeLab({ mac: { net0: 'bc:24:11:00:00:01' } });
  await assert.rejects(migrate.plan('demo.lab.yml', 'mgmt', 'restart'), /pins MAC bc:24:11:00:00:01 but the VM has BC:24:11:AA:BB:CC/);
});

test('a pinned UUID that differs from the VM stops the migration', async () => {
  writeLab({ uuid: '99999999-2222-3333-4444-555555555555' });
  await assert.rejects(migrate.plan('demo.lab.yml', 'mgmt', 'restart'), /pins UUID/);
});

test('bad mode, unknown link and an undeployed gateway are refused', async () => {
  writeLab();
  await assert.rejects(migrate.plan('demo.lab.yml', 'mgmt', 'sometime'), /mode must be live or restart/);
  await assert.rejects(migrate.plan('demo.lab.yml', 'nope', 'live'), /no link "nope"/);
  mgmtSettings.setGateway({ vmid: 8999, hostKey: 'ssh-ed25519 AAAA', phase: 'configuring' });
  await assert.rejects(migrate.plan('demo.lab.yml', 'mgmt', 'live'), /still being set up/);
});

test('migrate back: only a managed link, only to a real external bridge, MAC kept', async () => {
  const net = require('../lib/network-manager');
  const migrateOut = require('../lib/mgmt-net/migrate-out');
  net.listBridges = async () => [{ iface: 'vmbr3' }, { iface: 'vmbr9999' }];
  mgmtSettings.setGateway({ vmid: 8999, hostKey: 'ssh-ed25519 AAAA', phase: 'ready' });
  writeLab();
  await assert.rejects(migrateOut.plan('demo.lab.yml', 'mgmt', 'restart', 'vmbr3'), /not on the managed network/);
  const managed = yaml.load(fs.readFileSync(path.join(dir, 'demo.lab.yml'), 'utf-8'));
  managed.links[0] = { name: 'mgmt', managed: true, endpoints: managed.links[0].endpoints };
  fs.writeFileSync(path.join(dir, 'demo.lab.yml'), yaml.dump(managed));
  await assert.rejects(migrateOut.plan('demo.lab.yml', 'mgmt', 'restart', 'vmbr9999'), /managed network's own lab bridge/);
  await assert.rejects(migrateOut.plan('demo.lab.yml', 'mgmt', 'restart', 'vmbr42'), /does not exist/);
  const plan = await migrateOut.plan('demo.lab.yml', 'mgmt', 'live', 'vmbr3');
  assert.equal(plan.direction, 'off');
  assert.deepEqual([plan.endpoints[0].mac, plan.endpoints[0].toBridge, plan.endpoints[0].newIp], ['BC:24:11:AA:BB:CC', 'vmbr3', null]);
  assert.ok(plan.notes.some((n) => /parked, not deleted/.test(n)));
});
