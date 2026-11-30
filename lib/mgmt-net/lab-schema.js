// Lab YAML rules for links on the labber-managed lab management network,
// called from lib/lab-files.js's validateTopology(). Pure.
//
//   links:
//     - name: mgmt
//       managed: true          # attach to the gateway's lab bridge, DHCP-reserved
//       switchMode: live       # optional, for `update` moving an existing NIC
//       endpoints:             #   live    = re-point the running NIC, flap its link
//         - { node: fw1, interface: net0 }   restart = shut down, change, start (default)
//
// A managed link names no bridge (labber uses the one in Settings), cannot
// also be `external`, and a lab has at most one -- each node's management
// NIC is the endpoint it has on that link.
const SWITCH_MODES = ['live', 'restart'];

function validateManagedLinks(topo) {
  const managed = [];
  for (const link of topo.links || []) {
    if (link.switchMode !== undefined && !SWITCH_MODES.includes(link.switchMode)) {
      throw new Error(`Link "${link.name}": \`switchMode\` must be one of ${SWITCH_MODES.join(', ')}`);
    }
    if (link.managed === undefined) continue;
    if (typeof link.managed !== 'boolean') throw new Error(`Link "${link.name}": \`managed\` must be true or false`);
    if (!link.managed) continue;
    if (link.external) throw new Error(`Link "${link.name}" cannot be both \`managed\` and \`external\` -- managed links use the gateway's lab bridge`);
    if (link.bridge) throw new Error(`Link "${link.name}" is managed, so it takes no \`bridge\` (labber uses the lab bridge from Settings)`);
    managed.push(link);
  }
  if (managed.length > 1) {
    throw new Error(`Only one managed link per lab (found ${managed.map((l) => `"${l.name}"`).join(', ')}) -- put every management NIC on the same one`);
  }
  if (managed.length) {
    const seen = new Set();
    for (const ep of managed[0].endpoints || []) {
      if (seen.has(ep.node)) throw new Error(`Link "${managed[0].name}": node "${ep.node}" has more than one interface on the managed link`);
      seen.add(ep.node);
    }
  }
}

const managedLinkOf = (topo) => (topo.links || []).find((l) => l.managed === true) || null;

module.exports = { validateManagedLinks, managedLinkOf, SWITCH_MODES };
