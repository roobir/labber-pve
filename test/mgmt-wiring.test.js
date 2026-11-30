// Licence safety when `update` moves a NIC: the MAC must survive, and the
// two switch modes must do what they say. Proxmox is a recording fake.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
process.env.LABBER_LINK_FLAP_MS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const pve = require('../lib/proxmox-client');
const { reconcileWiring, raiseLinks } = require('../lib/deploy/wiring');
const { validateTopology } = require('../lib/lab-files');

let calls = [];
let running = true;
pve.setVmConfig = async (vmid, params) => calls.push(['set', vmid, params]);
pve.getVmStatus = async () => ({ status: running ? 'running' : 'stopped' });
pve.stopVm = async (vmid) => calls.push(['stop', vmid]);

const LIVE = 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr0,firewall=0';
const topo = (switchMode) => ({
  nodes: { f5: { kind: 'f5_bigip_ve' } },
  links: [{ name: 'mgmt', managed: true, ...(switchMode ? { switchMode } : {}), endpoints: [{ node: 'f5', interface: 'net0' }] }],
});
const ctx = (switchMode) => ({
  topo: topo(switchMode),
  state: { nodes: { f5: { vmid: 9100 } }, bridges: { mgmt: { iface: 'vmbr9999' } } },
  nodeHw: { f5: { nics: 1, nicModel: 'virtio' } },
  cfgByNode: { f5: { net0: LIVE } },
  dirty: new Set(),
  stopped: new Set(),
  linkUps: [],
  onProgress: () => {},
});

test('an unpinned NIC moved to another bridge keeps its MAC (no new random MAC)', async () => {
  calls = [];
  const c = ctx();
  await reconcileWiring(c);
  assert.deepEqual(calls, [['set', 9100, { net0: 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr9999,firewall=0' }]]);
  assert.ok(c.dirty.has('f5'), 'default behaviour: restart at the end, as before');
});

test('switchMode live: same MAC, link held down until raiseLinks (after reservations), no restart', async () => {
  calls = [];
  const c = ctx('live');
  await reconcileWiring(c);
  assert.deepEqual(calls.map((x) => x[2].net0), ['virtio=BC:24:11:AA:BB:CC,bridge=vmbr9999,firewall=0,link_down=1']);
  assert.equal(c.linkUps.length, 1, 'link stays down: the reservation is not on the gateway yet');
  await raiseLinks(c.linkUps, () => {});
  assert.equal(calls[1][2].net0, 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr9999,firewall=0');
  assert.equal(c.dirty.size, 0);
});

test('switchMode restart: shut down first, then change, start later', async () => {
  calls = [];
  const c = ctx('restart');
  await reconcileWiring(c);
  assert.deepEqual(calls[0], ['stop', 9100]);
  assert.equal(calls[1][2].net0, 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr9999,firewall=0');
  assert.ok(c.stopped.has('f5') && c.dirty.has('f5'));
});

test('with a switchMode, a stopped node is reconfigured but never started (it may be a running node\'s twin)', async () => {
  for (const mode of ['live', 'restart']) {
    calls = [];
    running = false;
    const c = ctx(mode);
    await reconcileWiring(c);
    assert.deepEqual(calls, [['set', 9100, { net0: 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr9999,firewall=0' }]], mode);
    assert.equal(c.dirty.size, 0, `${mode}: not marked for restart`);
    assert.equal(c.linkUps.length, 0);
  }
  running = true;
});

test('lab YAML: managed links', () => {
  assert.doesNotThrow(() => validateTopology(topo('live')));
  assert.throws(() => validateTopology({ ...topo(), links: [{ ...topo().links[0], external: true, bridge: 'vmbr0' }] }), /cannot be both/);
  assert.throws(() => validateTopology({ ...topo(), links: [{ ...topo().links[0], bridge: 'vmbr5' }] }), /takes no `bridge`/);
  assert.throws(() => validateTopology({ ...topo(), links: [topo().links[0], { ...topo().links[0], name: 'mgmt2' }] }), /Only one managed link/);
  assert.throws(() => validateTopology(topo('sometimes')), /switchMode/);
});
