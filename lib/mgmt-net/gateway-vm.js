// The gateway VM on Proxmox: preflight, clone, NIC setup, upstream link
// switch, ownership check and removal. Proxmox API calls only.
//
// Safety rules enforced here, not left to the operator:
//   - the lab bridge must have no physical ports (bridge_ports empty), or the
//     gateway's DHCP server would answer on a real network
//   - net1 (upstream) is created link-down; only setUpstreamLink() raises it
//   - the upstream IP may not be the Proxmox host's own address
//   - destroy only touches a VM whose name AND description carry the labber
//     gateway marker, so a reused VMID can never take another VM with it
const pve = require('../proxmox-client');
const net = require('../network-manager');
const vendors = require('../vendor-profiles');
const configStore = require('../config-store');

const KIND = 'openwrt_gateway';
const VM_NAME = 'labber-gw';
const MARKER = 'labber-pve:gateway -- managed by labber-pve (Settings -> Lab management network); do not edit by hand';

function nicValue(bridge, linkDown, mac) {
  return `virtio${mac ? `=${mac}` : ''},bridge=${bridge},firewall=0${linkDown ? ',link_down=1' : ''}`;
}

const macOf = (netValue) => (/^[a-z0-9]+=([0-9A-Fa-f:]{17})/.exec(netValue || '') || [])[1] || null;

async function preflight(settings) {
  const errors = [];
  let profile = null;
  try {
    profile = vendors.requireProfile(KIND, settings.gateway.templateVersion || undefined);
  } catch (err) {
    errors.push(`${err.message} -- upload the OpenWrt image in Templates as "OpenWrt (labber gateway)" first`);
  }
  const vmid = Number(settings.gateway.vmid);
  const [vms, cts, bridges] = await Promise.all([pve.listVms(), pve.listContainers(), net.listBridges()]);
  if ([...vms, ...cts].some((v) => Number(v.vmid) === vmid)) errors.push(`VMID ${vmid} is already in use in Proxmox -- pick a free one`);
  const upstream = bridges.find((b) => b.iface === settings.upstream.bridge);
  if (!upstream) errors.push(`upstream bridge ${settings.upstream.bridge} does not exist on this Proxmox node`);
  const lab = bridges.find((b) => b.iface === settings.lab.bridge);
  if (lab && lab.bridgePorts) {
    errors.push(`lab bridge ${lab.iface} has physical ports (${lab.bridgePorts}) -- the lab bridge must be isolated, or the gateway's DHCP would reach a real network`);
  }
  let proxmoxHost = '';
  try {
    proxmoxHost = new URL(configStore.get().host).hostname;
  } catch (err) {
    errors.push('the Proxmox host in Settings -> Connection is not a valid URL');
  }
  if (proxmoxHost === settings.upstream.ip) errors.push(`upstream IP ${settings.upstream.ip} is the Proxmox host's own address`);
  return { errors, profile, createLabBridge: !lab };
}

async function create(settings, profile, onProgress) {
  const vmid = Number(settings.gateway.vmid);
  const storage = configStore.get().diskStorage;
  onProgress(`cloning ${profile.label} template ${profile.templateId} as VMID ${vmid} (full clone)...`);
  await pve.cloneVm({ templateId: profile.templateId, newId: vmid, name: VM_NAME, full: true, ...(storage ? { targetStorage: storage } : {}) });
  onProgress(`configuring ${VM_NAME}: net0 -> ${settings.lab.bridge} (lab), net1 -> ${settings.upstream.bridge} (upstream, LINK DOWN)`);
  await pve.setVmConfig(vmid, {
    description: MARKER,
    onboot: 1,
    cores: settings.gateway.cores,
    memory: settings.gateway.memory,
    net0: nicValue(settings.lab.bridge, false),
    net1: nicValue(settings.upstream.bridge, true),
  });
  return vmid;
}

async function assertOwned(vmid) {
  const cfg = await pve.getVmConfig(vmid);
  if (cfg.name !== VM_NAME || !String(cfg.description || '').includes('labber-pve:gateway')) {
    throw new Error(`VMID ${vmid} is "${cfg.name}" without the labber gateway marker -- refusing to touch it`);
  }
  return cfg;
}

// Raises or drops the upstream link, keeping net1's MAC and bridge as they are.
async function setUpstreamLink(vmid, up) {
  const cfg = await assertOwned(vmid);
  const bridge = (/bridge=([^,]+)/.exec(cfg.net1 || '') || [])[1];
  if (!bridge) throw new Error(`gateway VM ${vmid} has no net1 bridge -- redeploy it`);
  await pve.setVmConfig(vmid, { net1: nicValue(bridge, !up, macOf(cfg.net1)) });
}

async function upstreamLinkIsDown(vmid) {
  const cfg = await assertOwned(vmid);
  return /(^|,)link_down=1(,|$)/.test(cfg.net1 || '');
}

async function destroy(vmid, onProgress) {
  await assertOwned(vmid);
  onProgress(`stopping and deleting gateway VM ${vmid}...`);
  await pve.stopVm(vmid, { graceful: false }).catch(() => {}); // already stopped is fine
  await pve.deleteVm(vmid);
}

module.exports = { KIND, VM_NAME, preflight, create, assertOwned, setUpstreamLink, upstreamLinkIsDown, destroy, nicValue };
