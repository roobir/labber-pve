// The way back: moves a deployed lab's managed link off the labber-managed
// lab network onto an existing external bridge (e.g. the one it came from),
// with the same licence safety as migrate.js -- MAC, NIC model, NIC slot and
// UUID pinned first and verified after; only the bridge changes.
//
// The lab's reservations are parked (taken off the gateway, address
// remembered, so moving back onto the managed network later lands on the same
// IP). The nodes take their address from whatever serves that bridge, so
// labber forgets their 10.99.x.x management IP rather than show a stale one.
const yaml = require('js-yaml');
const net = require('../network-manager');
const labManager = require('../lab-manager');
const mgmtSettings = require('./settings');
const jobs = require('./jobs');
const common = require('./migrate-common');

async function plan(labFile, linkName, mode = 'restart', bridge) {
  common.checkMode(mode);
  const { topo, state, link } = common.loadLink(labFile, linkName);
  if (!link.managed) throw common.fail(`link "${linkName}" is not on the managed network -- nothing to move back`);
  const labBridge = mgmtSettings.get().lab.bridge;
  if (!bridge) throw common.fail('pick the external bridge to move back to');
  if (bridge === labBridge) throw common.fail(`${bridge} is the managed network's own lab bridge -- pick an external bridge`);
  const bridges = await net.listBridges();
  if (!bridges.some((b) => b.iface === bridge)) throw common.fail(`bridge ${bridge} does not exist on this Proxmox node`, 404);

  const endpoints = await common.inspectEndpoints(topo, state, link);
  for (const ep of endpoints) {
    ep.toBridge = bridge;
    ep.newIp = null; // decided by whatever serves that bridge
  }
  const notes = [
    'MAC, NIC model and NIC slot stay exactly the same; only the bridge changes',
    mode === 'live' ? 'live: each running NIC is re-pointed and its link flapped, so the guest asks that network\'s DHCP again -- no restart' : 'restart: each running node is shut down gracefully, changed, then started',
    'stopped nodes are only reconfigured and stay stopped',
    `the nodes get their address from whatever serves ${bridge}; labber clears their managed address -- set the new one on each card (or let a first-boot runbook detect it)`,
    'nodes with a static management IP inside the appliance keep it -- set an address valid on that network with the vendor\'s set-mgmt-ip runbook',
    'their reservations are parked, not deleted: moving the lab back onto the managed network later gives the same addresses',
  ];
  const warning = common.liveModeWarning(mode, endpoints);
  if (warning) notes.unshift(warning);
  return { direction: 'off', lab: labFile, link: linkName, mode, bridge, endpoints, notes };
}

function rewriteLab(labFile, linkName, mode, bridge, endpoints) {
  const raw = labManager.parseTopologyRaw(labFile);
  // A first-boot runbook may have saved the managed 10.99.x.x address into the
  // lab file; it must not come back on a redeploy onto the external bridge.
  for (const ep of endpoints) delete raw.nodes[ep.node].mgmtIp;
  const link = raw.links.find((l) => l.name === linkName);
  delete link.managed;
  link.external = true;
  link.bridge = bridge;
  link.switchMode = mode;
  labManager.validateTopology(raw);
  labManager.writeLab(labFile, yaml.dump(raw));
}

// The managed address is no longer theirs to use: drop it from the deploy
// state so cards, web rp and the relay don't point at a dead 10.99.x.x.
function forgetManagedAddresses(labFile, endpoints, progress) {
  const state = labManager.readState(labFile);
  for (const ep of endpoints) {
    const node = state.nodes[ep.node];
    if (!node) continue;
    delete node.mgmtNet;
    if (node.mgmtIp === ep.oldIp) delete node.mgmtIp;
  }
  labManager.writeState(labFile, state);
  progress('cleared the managed addresses from the nodes -- set their new address on each card once they have one');
}

function apply(labFile, linkName, mode, bridge, user) {
  return jobs.start('migrate', { action: `migrate ${labFile} link ${linkName} back to ${bridge}`, user, lock: 'mgmt-migrate' }, async (progress) => {
    const result = await plan(labFile, linkName, mode, bridge);
    common.backupLab(labFile, progress);
    result.endpoints.forEach((ep) => progress(`  ${ep.node}:${ep.iface} ${ep.model}=${ep.mac}: ${ep.fromBridge} -> ${bridge}, ${ep.oldIp || 'no IP'} -> (from ${bridge})`));
    common.pinIdentity(labFile, result.endpoints, progress);
    rewriteLab(labFile, linkName, mode, bridge, result.endpoints);
    progress(`link "${linkName}" is now external on ${bridge} (switchMode: ${mode})`);
    await labManager.update(labFile, (line) => progress(line)); // parks the reservations (no managed link left)
    forgetManagedAddresses(labFile, result.endpoints, progress);
    await common.verify(result.endpoints, progress);
    return result;
  });
}

module.exports = { plan, apply };
