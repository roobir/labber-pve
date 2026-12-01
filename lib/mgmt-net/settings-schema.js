// Defaults and validation for Settings -> Lab management network. Pure: no
// file or network access, so every rule here is covered by node:test.
// lib/mgmt-net/settings.js stores what this accepts.
const addr = require('./addressing');

const IFACE_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,14}$/; // Linux IFNAMSIZ: 15 characters
const LEASE_RE = /^(\d+[mhd]?|infinite)$/;

const DEFAULTS = Object.freeze({
  enabled: false,
  gateway: { templateVersion: '', vmid: 8999, cores: 1, memory: 256 },
  upstream: { bridge: '', ip: '', prefix: 24, gateway: '' },
  lab: { bridge: '', ip: '10.99.0.1', prefix: 20, reservedStart: 10, reservedLimit: 1990, dhcpStart: 2000, dhcpLimit: 2000, leaseTime: '12h' },
  labberSources: [],
  forwards: { enabled: false, services: [22, 443, 80], allowedSources: [] },
  // Outbound NAT for lab nodes: off = they can start no connection beyond the
  // lab subnet. On = only to `destinations` (0.0.0.0/0 = anywhere), SNAT'd to
  // the gateway's upstream IP. `dns` is handed to lab nodes by DHCP.
  outbound: { enabled: false, destinations: [], dns: [] },
  // New-lab wizard: a new lab starts with a managed `mgmt` link for every node
  // (only while the gateway is ready; public/js/wizard-mgmt-link.js). A UI
  // default, nothing on the gateway. The name predates that and is kept so
  // saved settings still load.
  wizardFirstLinkManaged: true,
});

function withDefaults(saved = {}) {
  return {
    enabled: saved.enabled === undefined ? DEFAULTS.enabled : !!saved.enabled,
    gateway: { ...DEFAULTS.gateway, ...(saved.gateway || {}) },
    upstream: { ...DEFAULTS.upstream, ...(saved.upstream || {}) },
    lab: { ...DEFAULTS.lab, ...(saved.lab || {}) },
    labberSources: Array.isArray(saved.labberSources) ? saved.labberSources : [],
    forwards: { ...DEFAULTS.forwards, ...(saved.forwards || {}) },
    outbound: { ...DEFAULTS.outbound, ...(saved.outbound || {}) },
    wizardFirstLinkManaged: saved.wizardFirstLinkManaged === undefined ? DEFAULTS.wizardFirstLinkManaged : !!saved.wizardFirstLinkManaged,
  };
}

function checkCidrList(list, what, errors) {
  for (const cidr of list) {
    try {
      addr.parseCidr(cidr);
    } catch (err) {
      errors.push(`${what}: ${err.message}`);
    }
  }
}

function checkUpstream(up, errors) {
  if (!IFACE_RE.test(up.bridge)) errors.push('upstream bridge must be an existing bridge name, e.g. vmbr0');
  if (!addr.isIpv4(up.ip)) errors.push('upstream IP must be an IPv4 address');
  if (!addr.isIpv4(up.gateway)) errors.push('upstream gateway must be an IPv4 address');
  if (errors.length) return;
  if (!addr.inSubnet(up.gateway, up.ip, up.prefix)) errors.push(`upstream gateway ${up.gateway} is not inside ${up.ip}/${up.prefix}`);
  if (up.gateway === up.ip) errors.push('upstream IP and upstream gateway must differ');
}

function checkRange(lab, start, limit, what, errors) {
  const { size } = addr.subnetOf(lab.ip, lab.prefix);
  if (!Number.isInteger(start) || !Number.isInteger(limit) || start < 2 || limit < 1) {
    errors.push(`${what}: start must be 2 or more and the size at least 1`);
  } else if (start + limit > size - 1) {
    errors.push(`${what}: ${start}..${start + limit - 1} does not fit in a /${lab.prefix} (last usable offset ${size - 2})`);
  }
}

function checkLab(lab, up, errors) {
  if (!IFACE_RE.test(lab.bridge)) errors.push('lab bridge must be a bridge name, e.g. vmbr9999');
  if (lab.bridge && lab.bridge === up.bridge) errors.push('the lab bridge and the upstream bridge must be different bridges');
  if (!addr.isIpv4(lab.ip)) return errors.push('gateway lab IP must be an IPv4 address');
  try {
    addr.subnetOf(lab.ip, lab.prefix);
  } catch (err) {
    return errors.push(`lab prefix: ${err.message}`);
  }
  if (addr.isIpv4(up.ip) && (addr.inSubnet(up.ip, lab.ip, lab.prefix) || addr.inSubnet(lab.ip, up.ip, up.prefix))) {
    errors.push(`the lab subnet ${lab.ip}/${lab.prefix} overlaps the upstream subnet ${up.ip}/${up.prefix}`);
  }
  if (!LEASE_RE.test(String(lab.leaseTime))) errors.push('lease time must look like 12h, 30m, 7d or infinite');
  checkRange(lab, lab.reservedStart, lab.reservedLimit, 'reserved range', errors);
  checkRange(lab, lab.dhcpStart, lab.dhcpLimit, 'dynamic DHCP range', errors);
  const gwOffset = addr.offsetOf(lab.ip, lab.ip, lab.prefix);
  const overlaps = (a, al, b, bl) => a < b + bl && b < a + al;
  if (overlaps(lab.reservedStart, lab.reservedLimit, lab.dhcpStart, lab.dhcpLimit)) errors.push('the reserved range and the dynamic DHCP range overlap');
  for (const [s, l, what] of [[lab.reservedStart, lab.reservedLimit, 'reserved'], [lab.dhcpStart, lab.dhcpLimit, 'dynamic DHCP']]) {
    if (overlaps(s, l, gwOffset, 1)) errors.push(`the ${what} range includes the gateway's own lab IP ${lab.ip}`);
  }
}

// -> list of human-readable problems; empty means the settings are usable.
function validate(settings) {
  const errors = [];
  const s = withDefaults(settings);
  const vmid = Number(s.gateway.vmid);
  if (!Number.isInteger(vmid) || vmid < 100 || vmid > 999999999) errors.push('gateway VMID must be a whole number of 100 or more');
  for (const key of ['cores', 'memory']) {
    if (!Number.isInteger(Number(s.gateway[key])) || Number(s.gateway[key]) < 1) errors.push(`gateway ${key} must be a whole number above 0`);
  }
  const upErrors = [];
  checkUpstream(s.upstream, upErrors);
  errors.push(...upErrors);
  checkLab(s.lab, s.upstream, errors);
  if (!s.labberSources.length) errors.push('add at least one network labber-pve connects from (it is the only source allowed to SSH to the gateway)');
  checkCidrList(s.labberSources, 'labber source', errors);
  if (s.forwards.enabled) {
    if (!s.forwards.allowedSources.length) errors.push('port forwards need at least one allowed source network (who may use them)');
    checkCidrList(s.forwards.allowedSources, 'port-forward source', errors);
    const bad = s.forwards.services.filter((p) => !addr.FORWARD_BASES[p]);
    if (bad.length) errors.push(`port forwards support only ${Object.keys(addr.FORWARD_BASES).join(', ')} (got ${bad.join(', ')})`);
    if (s.lab.reservedStart + s.lab.reservedLimit - 1 > addr.MAX_FORWARD_OFFSET) {
      errors.push(`port forwards need the reserved range to end at offset ${addr.MAX_FORWARD_OFFSET} or below`);
    }
  }
  checkOutbound(s.outbound, errors);
  return errors;
}

// DNS servers must be reachable through the allow-list, or lookups just hang.
function checkOutbound(out, errors) {
  if (!out.enabled) return;
  if (!out.destinations.length) errors.push('outbound NAT needs at least one destination (0.0.0.0/0 for anywhere)');
  checkCidrList(out.destinations, 'outbound destination', errors);
  for (const ip of out.dns) {
    if (!addr.isIpv4(ip)) errors.push(`outbound DNS server "${ip}" is not an IPv4 address`);
    else if (!out.destinations.some((c) => { try { return addr.cidrContains(c, ip); } catch (e) { return false; } })) {
      errors.push(`outbound DNS server ${ip} is not inside any outbound destination -- add it (e.g. ${ip}/32)`);
    }
  }
}

module.exports = { DEFAULTS, IFACE_RE, withDefaults, validate };
