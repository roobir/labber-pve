// What deploy / destroy do for a managed link (lib/mgmt-net/lab-hooks.js),
// with Proxmox and the gateway sync faked: addresses reserved from each NIC's
// live MAC before boot, saved on the nodes, parked on destroy -- and nothing
// at all for a lab without a managed link.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const pve = require('../lib/proxmox-client');
const gatewaySync = require('../lib/mgmt-net/gateway-sync');
const mgmtSettings = require('../lib/mgmt-net/settings');
const reservations = require('../lib/mgmt-net/reservations');
const hooks = require('../lib/mgmt-net/lab-hooks');

const MACS = { 9259: 'BC:24:11:00:00:59', 9845: 'BC:24:11:00:00:45' };
pve.getVmConfig = async (vmid) => ({ net0: `virtio=${MACS[vmid]},bridge=vmbr9999,firewall=0` });
let syncs = [];
gatewaySync.sync = async (reason) => { syncs.push(reason); return { changed: true }; };

const topo = {
  nodes: { node1: { kind: 'fortios' }, node2: { kind: 'f5_bigip_ve' } },
  links: [{ name: 'mgmt', managed: true, endpoints: [{ node: 'node1', interface: 'net0' }, { node: 'node2', interface: 'net0' }] }],
};
const freshState = () => ({ nodes: { node1: { vmid: 9259, kind: 'fortios' }, node2: { vmid: 9845, kind: 'f5_bigip_ve' } }, bridges: {} });

test.before(() => {
  mgmtSettings.save({
    enabled: true,
    upstream: { bridge: 'vmbr3', ip: '192.168.10.205', prefix: 24, gateway: '192.168.10.1' },
    lab: { bridge: 'vmbr9999', ip: '10.99.0.1', prefix: 20 },
    labberSources: ['192.168.50.0/24'],
    forwards: { enabled: true, services: [22, 443, 80], allowedSources: ['192.168.60.0/23'] },
  });
  mgmtSettings.setGateway({ vmid: 8999, hostKey: 'ssh-ed25519 AAAA', phase: 'ready' });
});

test('deploy: each managed NIC gets a reserved address from its live MAC, saved on the node', async () => {
  syncs = [];
  const state = freshState();
  await hooks.reserveForLab({ name: 'fortigate-test.lab.yml', labName: 'fortigate-test', topo, state, onProgress: () => {} });
  assert.equal(state.nodes.node1.mgmtIp, '10.99.0.10');
  assert.equal(state.nodes.node2.mgmtIp, '10.99.0.11');
  assert.equal(state.nodes.node2.mgmtNet.mac, 'bc:24:11:00:00:45');
  assert.deepEqual(state.nodes.node1.mgmtNet.forwards, { 22: 20010, 443: 30010, 80: 40010 });
  assert.equal(state.nodes.node1.mgmtPort, 443);
  assert.deepEqual(syncs, ['lab fortigate-test']);
});

test('destroy parks the reservations and tells the gateway; a redeploy gets the same addresses', async () => {
  syncs = [];
  await hooks.releaseForLab('fortigate-test', () => {});
  assert.ok(reservations.forLab('fortigate-test').every((r) => !r.active));
  assert.deepEqual(syncs, ['lab fortigate-test destroyed']);
  const state = freshState();
  await hooks.reserveForLab({ name: 'fortigate-test.lab.yml', labName: 'fortigate-test', topo, state, onProgress: () => {} });
  assert.equal(state.nodes.node1.mgmtIp, '10.99.0.10');
});

test('a lab without a managed link never touches the gateway', async () => {
  syncs = [];
  const plain = { nodes: topo.nodes, links: [{ name: 'p2p', endpoints: topo.links[0].endpoints }] };
  assert.equal(hooks.assertReadyFor(plain), null);
  await hooks.reserveForLab({ name: 'plain.lab.yml', labName: 'plain', topo: plain, state: freshState(), onProgress: () => {} });
  await hooks.releaseForLab('plain', () => {});
  assert.deepEqual(syncs, []);
});

test('a managed lab refuses to deploy while the gateway is not ready', () => {
  mgmtSettings.setGateway({ vmid: 8999, hostKey: 'ssh-ed25519 AAAA', phase: 'configuring' });
  assert.throws(() => hooks.assertReadyFor(topo), /still being set up/);
  mgmtSettings.setGateway({ vmid: 8999, hostKey: 'ssh-ed25519 AAAA', phase: 'ready' });
});
