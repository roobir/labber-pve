// "How do I reach this node from my desk": the gateway's outside address for
// each forwarded service of a node on the managed lab network, e.g.
// { ssh: "10.20.30.250:20012", https: "10.20.30.250:30012" }. Shared by
// the dashboard card (lib/lab-status.js) and Settings (routes/mgmt-net-data.js).
// {} when forwards are off -- then web rp / the relay are the way in.
const mgmtSettings = require('./settings');
const addr = require('./addressing');

const SERVICE_NAMES = { 22: 'ssh', 443: 'https', 80: 'http' };

function accessFor(ip, settings) {
  if (!settings.forwards.enabled || !settings.upstream.ip || !addr.isIpv4(ip)) return {};
  const ports = addr.forwardPorts(ip, settings.lab.ip, settings.lab.prefix, settings.forwards.services);
  return Object.fromEntries(Object.entries(ports).map(([port, outside]) => [SERVICE_NAMES[port], `${settings.upstream.ip}:${outside}`]));
}

// For a node's deploy state: null unless it sits on the managed network. A
// broken settings file must not break the dashboard poll, so it degrades to
// "no forwards" with a log line.
function nodeAccess(nodeState) {
  if (!nodeState || !nodeState.mgmtNet) return null;
  try {
    return { ip: nodeState.mgmtNet.ip, access: accessFor(nodeState.mgmtNet.ip, mgmtSettings.get()) };
  } catch (err) {
    console.error(`mgmt-net: cannot read settings for node access (${err.message})`);
    return { ip: nodeState.mgmtNet.ip, access: {} };
  }
}

module.exports = { accessFor, nodeAccess };
