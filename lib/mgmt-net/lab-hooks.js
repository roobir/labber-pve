// What deploy / update / destroy (lib/deploy/) do for a lab's managed link.
// A lab with no managed link -- every lab that existed before this feature --
// never reaches the gateway through here: each hook returns before any SSH
// or reservation work unless the lab has (or had) a managed link.
//
// The management IP is decided BEFORE the node boots: labber reads the MAC
// Proxmox gave the NIC, reserves an address for it, pushes the reservation
// to the gateway, and stores the IP on the node -- so the dashboard card,
// web rp, the relay and runbooks know the address from the start, without a
// guest agent and without waiting for a lease.
const pve = require('../proxmox-client');
const identity = require('../node-identity');
const vendors = require('../vendor-profiles');
const { writeState } = require('../lab-files');
const mgmtSettings = require('./settings');
const reservations = require('./reservations');
const gatewaySync = require('./gateway-sync');
const addr = require('./addressing');
const { managedLinkOf } = require('./lab-schema');
const events = require('./events');

// Throws (before anything is cloned) when a lab needs the managed network
// but it isn't ready, so a deploy never gets half-way and then fails.
function assertReadyFor(topo) {
  if (!managedLinkOf(topo)) return null;
  const state = mgmtSettings.readiness();
  if (!state.ready) throw new Error(`this lab has a managed link, but ${state.reason}`);
  return state.settings;
}

function labBridge() {
  const settings = assertReadyFor({ links: [{ managed: true }] });
  return settings.lab.bridge;
}

function accessFor(ip, settings) {
  if (!settings.forwards.enabled) return {};
  return addr.forwardPorts(ip, settings.lab.ip, settings.lab.prefix, settings.forwards.services);
}

// After wiring, before boot (deploy) / before restarts (update).
async function reserveForLab({ name, labName, topo, state, onProgress }) {
  const link = managedLinkOf(topo);
  if (!link) return releaseForLab(labName, onProgress); // no-op unless it used to have one
  const settings = assertReadyFor(topo);
  const wanted = new Set();
  for (const ep of link.endpoints) {
    const nodeState = state.nodes[ep.node];
    const cfg = await pve.getVmConfig(nodeState.vmid);
    const mac = identity.parseMac(cfg[ep.interface]);
    const entry = reservations.reserveNode({ lab: labName, node: ep.node, iface: ep.interface, mac }, settings);
    wanted.add(entry.key);
    if (entry.sharedWith) {
      const live = entry.activeTwins.length ? ` -- ALSO DEPLOYED: ${entry.activeTwins.join(', ')}; never run both at once` : '';
      onProgress(`  ${ep.node}:${ep.interface}: MAC ${entry.mac} is shared with ${entry.sharedWith.join(', ')}, so it gets the same address${live}`);
      events.record('reservation.shared-mac', `${labName}/${ep.node} shares MAC ${entry.mac} (${entry.ip}) with ${entry.sharedWith.join(', ')}${live}`, { level: live ? 'warn' : 'info' });
    }
    const profile = vendors.getProfile(nodeState.kind) || {};
    nodeState.mgmtIp = entry.ip;
    nodeState.mgmtPort = nodeState.mgmtPort || profile.guiPort || 443;
    nodeState.mgmtNet = { ip: entry.ip, mac: entry.mac, iface: ep.interface, forwards: accessFor(entry.ip, settings) };
    const ports = Object.entries(nodeState.mgmtNet.forwards).map(([p, o]) => `${p}->gw:${o}`).join(', ');
    onProgress(`  ${ep.node}:${ep.interface} (${entry.mac}) -> ${entry.ip} on the managed network${ports ? ` [${ports}]` : ''}`);
  }
  for (const r of reservations.forLab(labName).filter((e) => e.active && !wanted.has(e.key))) {
    reservations.park(r.key);
    if (state.nodes[r.node]) delete state.nodes[r.node].mgmtNet;
    onProgress(`  ${r.node}:${r.iface} left the managed network -- its address ${r.ip} is parked for later`);
  }
  writeState(name, state);
  onProgress('pushing DHCP reservations to the labber gateway...');
  const result = await gatewaySync.sync(`lab ${labName}`);
  onProgress(result.changed ? '  gateway updated' : '  gateway already up to date');
  events.record('lab.reserved', `${labName}: ${wanted.size} node(s) on the managed network`, { detail: { lab: labName, nodes: [...wanted] } });
}

// After destroy: park the lab's reservations (IPs remembered for the next
// deploy) and tell the gateway. A gateway that can't be reached must not
// block a destroy -- the next successful sync removes the stale entries.
async function releaseForLab(labName, onProgress) {
  if (!reservations.setLabActive(labName, false)) return;
  try {
    await gatewaySync.sync(`lab ${labName} destroyed`);
    onProgress('removed the lab\'s DHCP reservations from the labber gateway');
  } catch (err) {
    onProgress(`WARNING: could not update the labber gateway (${err.message}) -- its reservations are cleared on the next sync`);
    events.record('sync.deferred', `${labName} destroyed but the gateway was not updated: ${err.message}`, { level: 'warn' });
  }
}

module.exports = { assertReadyFor, labBridge, reserveForLab, releaseForLab };
