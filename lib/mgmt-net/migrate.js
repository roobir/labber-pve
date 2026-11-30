// Moves an existing, deployed lab's link (typically the "mgmt" link on the
// shared office bridge, where nodes took leases from someone else's DHCP)
// onto the labber-managed lab network -- without touching any licence:
//   - every endpoint keeps its NIC slot, NIC model and MAC (the MAC is pinned
//     into the lab file first, so this move and every later redeploy keep it)
//   - the SMBIOS UUID is pinned too when it isn't already
//   - only the NIC's bridge changes; the node is either switched live (NIC
//     re-pointed, link held down until its address is reserved) or shut
//     down / changed / started
// plan() is the dry run; apply() runs it as a background job and re-reads
// every NIC afterwards to prove MAC/model/UUID are what they were. The way
// back is migrate-out.js; shared steps are in migrate-common.js.
const yaml = require('js-yaml');
const labManager = require('../lab-manager');
const mgmtSettings = require('./settings');
const reservations = require('./reservations');
const addr = require('./addressing');
const jobs = require('./jobs');
const common = require('./migrate-common');

async function plan(labFile, linkName, mode = 'restart') {
  common.checkMode(mode);
  const ready = mgmtSettings.readiness();
  if (!ready.ready) throw common.fail(ready.reason, 409);
  const { settings } = ready;
  const { topo, state, link } = common.loadLink(labFile, linkName);
  if (link.managed) throw common.fail(`link "${linkName}" is already managed`);
  const other = (topo.links || []).find((l) => l.managed);
  if (other) throw common.fail(`link "${other.name}" is already this lab's managed link`);

  const labName = labFile.replace(/\.lab\.yml$/, '');
  const keyOf = (ep) => `${labName}/${ep.node}/${ep.iface}`;
  const endpoints = await common.inspectEndpoints(topo, state, link);
  const ips = reservations.preview(endpoints.map(keyOf), settings, Object.fromEntries(endpoints.map((ep) => [keyOf(ep), ep.mac])));
  for (const ep of endpoints) {
    ep.toBridge = settings.lab.bridge;
    ep.newIp = ips[keyOf(ep)];
    ep.forwards = settings.forwards.enabled ? addr.forwardPorts(ep.newIp, settings.lab.ip, settings.lab.prefix, settings.forwards.services) : {};
  }
  const notes = [
    'MAC, NIC model and NIC slot stay exactly the same; only the bridge changes',
    mode === 'live' ? 'live: each running NIC is re-pointed with its link held down until its address is reserved, then brought up so the guest asks DHCP again -- no restart' : 'restart: each running node is shut down gracefully, changed, then started',
    'stopped nodes are only reconfigured and stay stopped',
    'nodes whose management IP is set statically inside the appliance (e.g. Check Point Gaia, a static F5) will not take DHCP -- set the new address with that vendor\'s set-mgmt-ip runbook afterwards',
    'any other saved-but-not-yet-applied edit to this lab is applied by the same update',
  ];
  const warning = common.liveModeWarning(mode, endpoints);
  if (warning) notes.unshift(warning);
  const known = reservations.list();
  for (const ep of endpoints) {
    const twins = known.filter((r) => r.mac === ep.mac.toLowerCase() && r.key !== keyOf(ep)).map((r) => r.key);
    if (twins.length) notes.push(`${ep.node}'s MAC ${ep.mac} is also used by ${twins.join(', ')} -- it shares that address (${ep.newIp}); never run both labs at once`);
  }
  return { direction: 'onto', lab: labFile, link: linkName, mode, endpoints, notes };
}

function rewriteLab(labFile, linkName, mode, endpoints) {
  const raw = labManager.parseTopologyRaw(labFile);
  // The old DHCP-era address must not come back on a redeploy: the managed
  // network assigns these nodes their address from now on.
  for (const ep of endpoints) delete raw.nodes[ep.node].mgmtIp;
  const link = raw.links.find((l) => l.name === linkName);
  delete link.external;
  delete link.bridge;
  link.managed = true;
  link.switchMode = mode;
  labManager.validateTopology(raw);
  labManager.writeLab(labFile, yaml.dump(raw));
}

function apply(labFile, linkName, mode, user) {
  return jobs.start('migrate', { action: `migrate ${labFile} link ${linkName} onto the managed network`, user, lock: 'mgmt-migrate' }, async (progress) => {
    const result = await plan(labFile, linkName, mode);
    common.backupLab(labFile, progress);
    result.endpoints.forEach((ep) => progress(`  ${ep.node}:${ep.iface} ${ep.model}=${ep.mac}: ${ep.fromBridge} -> ${ep.toBridge}, ${ep.oldIp || 'no IP'} -> ${ep.newIp}`));
    common.pinIdentity(labFile, result.endpoints, progress);
    rewriteLab(labFile, linkName, mode, result.endpoints);
    progress(`link "${linkName}" is now managed (switchMode: ${mode})`);
    await labManager.update(labFile, (line) => progress(line));
    await common.verify(result.endpoints, progress);
    return result;
  });
}

const currentJob = () => jobs.get('migrate');

module.exports = { plan, apply, currentJob };
