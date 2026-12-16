// What both migration directions share (onto the managed network:
// migrate.js; back to an external bridge: migrate-out.js): reading each
// endpoint's live NIC and identity, refusing when a lab-file pin disagrees
// with the VM, backing up the lab file, pinning MAC/UUID before the move, and
// the post-check that proves MAC / model / UUID are unchanged afterwards.
const fs = require('fs');
const path = require('path');
const { insideDir } = require('../safe-path');
const pve = require('../proxmox-client');
const identity = require('../node-identity');
const labManager = require('../lab-manager');
const { parseNicConfig } = require('../deploy/nics');
const vendors = require('../vendor-profiles');

const BACKUP_DIR = path.join(process.env.LABS_DIR || '/labs', '.mgmt-net', 'migrations');
const MODES = ['live', 'restart'];

const fail = (message, status = 400) => Object.assign(new Error(message), { status });

function checkMode(mode) {
  if (!MODES.includes(mode)) throw fail('mode must be live or restart');
}

// -> { topo, state, link } for a deployed lab's named link.
function loadLink(labFile, linkName) {
  const topo = labManager.parseTopology(labFile);
  const state = labManager.readState(labFile);
  if (!state) throw fail(`${labFile} is not deployed -- edit the link in the lab file and deploy instead`);
  const link = (topo.links || []).find((l) => l.name === linkName);
  if (!link) throw fail(`no link "${linkName}" in ${labFile}`, 404);
  return { topo, state, link };
}

// One entry per endpoint: live NIC + identity. A pin that disagrees with the
// live VM would make the update CHANGE the identity -- refused, with the fix.
async function inspectEndpoints(topo, state, link) {
  const endpoints = [];
  for (const ep of link.endpoints) {
    const vmid = state.nodes[ep.node].vmid;
    const cfg = await pve.getVmConfig(vmid);
    const nic = parseNicConfig(cfg[ep.interface]);
    if (!nic || !nic.mac) throw new Error(`${ep.node}:${ep.interface} has no MAC in Proxmox -- cannot migrate it safely`);
    const spec = topo.nodes[ep.node];
    const uuid = identity.parseIdentity(cfg).uuid;
    const pinnedMac = (spec.mac || {})[ep.interface];
    if (pinnedMac && pinnedMac.toLowerCase() !== nic.mac.toLowerCase()) {
      throw new Error(`${ep.node}:${ep.interface}: the lab file pins MAC ${pinnedMac} but the VM has ${nic.mac} -- fix the pin (anchor) before migrating`);
    }
    if (spec.uuid && uuid && spec.uuid.toLowerCase() !== uuid.toLowerCase()) {
      throw new Error(`${ep.node}: the lab file pins UUID ${spec.uuid} but the VM has ${uuid} -- fix the pin (anchor) before migrating`);
    }
    endpoints.push({
      node: ep.node, kind: spec.kind, iface: ep.interface, vmid, model: nic.model, mac: nic.mac, uuid, fromBridge: nic.bridge,
      oldIp: state.nodes[ep.node].mgmtIp || null, macPinned: !!pinnedMac, uuidPinned: !!spec.uuid,
    });
  }
  return endpoints;
}

function backupLab(labFile, progress) {
  fs.mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 });
  const backup = insideDir(BACKUP_DIR, `${labFile}.${Date.now()}.bak`);
  fs.writeFileSync(backup, labManager.readLab(labFile), { mode: 0o600 });
  progress(`saved the lab file as it was to ${backup}`);
}

// MAC (and UUID when not yet pinned) into the lab file, before anything moves.
function pinIdentity(labFile, endpoints, progress) {
  for (const ep of endpoints) {
    labManager.setNodeIdentityPin(labFile, ep.node, { uuid: ep.uuidPinned ? undefined : ep.uuid || undefined, mac: { [ep.iface]: ep.mac } });
  }
  progress(`pinned MAC${endpoints.some((e) => !e.uuidPinned) ? ' + UUID' : ''} in the lab file`);
}

async function verify(endpoints, progress) {
  const problems = [];
  for (const ep of endpoints) {
    const cfg = await pve.getVmConfig(ep.vmid);
    const nic = parseNicConfig(cfg[ep.iface]) || {};
    const uuid = identity.parseIdentity(cfg).uuid;
    const same = nic.mac === ep.mac && nic.model === ep.model && nic.bridge === ep.toBridge && (!ep.uuid || uuid === ep.uuid);
    if (same) progress(`  verified ${ep.node}:${ep.iface}: MAC ${nic.mac}, model ${nic.model}, now on ${nic.bridge}${ep.newIp ? ` -> ${ep.newIp}` : ''}`);
    else problems.push(`${ep.node}:${ep.iface} is ${nic.model}=${nic.mac} on ${nic.bridge} (uuid ${uuid}), expected ${ep.model}=${ep.mac} on ${ep.toBridge} (uuid ${ep.uuid})`);
  }
  if (problems.length) throw new Error(`post-check failed: ${problems.join('; ')}`);
}

// Live mode only moves a guest's address if it asks DHCP again when its link
// comes back; some appliances (F5 BIG-IP) don't. -> a plan note, or null.
function liveModeWarning(mode, endpoints) {
  if (mode !== 'live') return null;
  const stuck = endpoints.filter((ep) => (vendors.STATIC_PROFILES[ep.kind] || {}).renewsDhcpOnLinkUp === false);
  if (!stuck.length) return null;
  const label = (vendors.STATIC_PROFILES[stuck[0].kind] || {}).label || stuck[0].kind;
  return `WARNING: ${label} (${stuck.map((e) => e.node).join(', ')}) does not ask DHCP again when its link flaps -- in live mode it keeps its OLD address until it renews or restarts. Choose restart, or afterwards run "tmsh modify sys global-settings mgmt-dhcp disabled" then "... enabled" on each`;
}

module.exports = { checkMode, loadLink, inspectEndpoints, backupLab, pinIdentity, verify, fail, liveModeWarning };
