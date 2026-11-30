const pve = require('../proxmox-client');
const { parseNicConfig, wiredInterfaces, nicValue } = require('./nics');

const LINK_FLAP_MS = Number(process.env.LABBER_LINK_FLAP_MS) || 3000; // link held down during a live switch

// Every NIC the lab wants set, in order: first each link endpoint (wired to
// its link's bridge), then every NIC slot the vendor profile has that no link
// uses. Those still carry the golden template's placeholder `bridge=vmbr0`
// (template-builder.js sets every net0..netN-1 to it), which would put unused
// lab NICs live on the node's real management network -- so they are parked
// link-down instead. A pinned MAC is honored on both (some license checks read
// a MAC whether or not the NIC is wired).
//
// A generator, so the plan is produced lazily: a link naming an unknown node
// fails at that link, after the earlier ones were already applied.
function* wiringPlan(topo, state, nodeHw) {
  const wired = wiredInterfaces(topo);
  const macOf = (node, iface) => ((topo.nodes[node] && topo.nodes[node].mac) || {})[iface] || null;
  for (const link of topo.links || []) {
    const bridge = state.bridges[link.name].iface;
    for (const ep of link.endpoints || []) {
      const nodeState = state.nodes[ep.node];
      if (!nodeState) throw new Error(`Link "${link.name}" references unknown node "${ep.node}"`);
      // Model comes from the node's own vendor profile (a cisco_n9kv needs e1000).
      const model = nodeHw[ep.node].nicModel || 'virtio';
      const mac = macOf(ep.node, ep.interface);
      yield { node: ep.node, vmid: nodeState.vmid, iface: ep.interface, model, mac, bridge, parked: false, switchMode: link.switchMode,
        message: `wiring ${ep.node}:${ep.interface} -> ${bridge}`, value: nicValue(model, mac, bridge) };
    }
  }
  for (const [nodeName, nodeState] of Object.entries(state.nodes)) {
    const hw = nodeHw[nodeName];
    const model = hw.nicModel || 'virtio';
    for (let i = 0; i < hw.nics; i++) {
      const iface = `net${i}`;
      if ((wired[nodeName] || new Set()).has(iface)) continue;
      const mac = macOf(nodeName, iface);
      yield { node: nodeName, vmid: nodeState.vmid, iface, model, mac, bridge: 'vmbr0', parked: true,
        message: `  ${nodeName}:${iface} not wired to any link -- leaving disconnected`, value: nicValue(model, mac, null) };
    }
  }
}

// deploy: write every NIC.
async function applyWiring({ topo, state, nodeHw, onProgress }) {
  for (const nic of wiringPlan(topo, state, nodeHw)) {
    onProgress(nic.message);
    await pve.setVmConfig(nic.vmid, { [nic.iface]: nic.value });
  }
}

// update: write only the NICs whose live config differs, marking those nodes
// for a restart. A node with no live snapshot (brand new) always "differs", so
// it gets its full wiring exactly like a fresh deploy.
//
// An existing NIC always keeps the MAC it has now unless the lab pins another
// one: rewriting it without a MAC would make Proxmox invent a new one, and
// MAC-bound licences (F5, PAN-OS, ...) would be lost on a simple bridge move.
//
// A link's switchMode decides how an already-running node takes a change:
//   (unset)  as before: change applied, node restarted at the end of update
//   restart  shut the node down first, change it, start it at the end
//   live     re-point the running NIC and flap its link (no restart), so the
//            guest sees the cable re-plugged and asks DHCP again
async function reconcileWiring({ topo, state, nodeHw, cfgByNode, dirty, stopped, linkUps, onProgress }) {
  for (const nic of wiringPlan(topo, state, nodeHw)) {
    const live = parseNicConfig((cfgByNode[nic.node] || {})[nic.iface]);
    const same = live && live.bridge === nic.bridge && live.linkDown === nic.parked && live.model === nic.model && (!nic.mac || live.mac === nic.mac);
    if (same) continue;
    const mac = nic.mac || (live && live.mac) || null;
    const value = nic.parked ? nicValue(nic.model, mac, null) : nicValue(nic.model, mac, nic.bridge);
    onProgress(`${nic.message}${mac && !nic.mac ? ` (keeping MAC ${mac})` : ''}`);
    // With a switchMode, a STOPPED node is only reconfigured, never started:
    // it may be a twin of a running node (same MAC in another lab).
    if (nic.switchMode && live && !(await isRunning(nic.vmid))) {
      await pve.setVmConfig(nic.vmid, { [nic.iface]: value });
      onProgress(`  ${nic.node} is stopped -- left stopped; it uses the new bridge when next started`);
      continue;
    }
    if (nic.switchMode === 'live' && live && !nic.parked) {
      await switchLive(nic, value, linkUps, onProgress);
      continue;
    }
    if (nic.switchMode === 'restart' && live && !stopped.has(nic.node)) {
      onProgress(`  shutting ${nic.node} down before changing its NIC (switchMode: restart)...`);
      await pve.stopVm(nic.vmid, { graceful: true });
      stopped.add(nic.node);
    }
    await pve.setVmConfig(nic.vmid, { [nic.iface]: value });
    dirty.add(nic.node);
  }
}

async function isRunning(vmid) {
  return (await pve.getVmStatus(vmid)).status === 'running';
}

// Live switch, step 1: re-point the NIC to its new bridge with the link held
// DOWN. The link comes back up in raiseLinks(), which update runs only after
// the managed network's reservations are on the gateway -- otherwise the
// guest's DHCP request on link-up can beat its reservation and land on a
// dynamic address. Same MAC and NIC slot throughout.
async function switchLive(nic, value, linkUps, onProgress) {
  onProgress(`  live switch: ${nic.node}:${nic.iface} -> ${nic.bridge}, link held down until its address is ready`);
  await pve.setVmConfig(nic.vmid, { [nic.iface]: `${value},link_down=1` });
  linkUps.push({ node: nic.node, vmid: nic.vmid, iface: nic.iface, value });
}

// Live switch, step 2: link up -- the guest sees one carrier drop and asks DHCP again.
async function raiseLinks(linkUps, onProgress) {
  if (!linkUps.length) return;
  await new Promise((resolve) => setTimeout(resolve, LINK_FLAP_MS));
  for (const nic of linkUps) {
    onProgress(`  link up: ${nic.node}:${nic.iface}`);
    await pve.setVmConfig(nic.vmid, { [nic.iface]: nic.value });
  }
}

module.exports = { applyWiring, reconcileWiring, raiseLinks };
