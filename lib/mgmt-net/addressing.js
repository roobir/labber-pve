// IPv4 arithmetic for the labber-managed lab management network: subnet
// membership, host offsets, and the fixed port-forward scheme that lets many
// lab nodes share the gateway's single upstream IP.
//
// Port-forward scheme: a node's "offset" is its address minus the subnet's
// network address (10.99.0.123 in 10.99.0.0/20 -> 123). Each forwarded
// service has a base, and the outside port is base + offset, so the last
// digits always match the node's own address:
//   ssh   22  -> 20000 + offset   (10.99.0.123 -> gateway:20123)
//   https 443 -> 30000 + offset   (10.99.0.123 -> gateway:30123)
//   http  80  -> 40000 + offset   (10.99.0.123 -> gateway:40123)
// Offsets therefore stop at 9999, which is why forwards need every reserved
// address to sit below network + 10000.

const FORWARD_BASES = Object.freeze({ 22: 20000, 443: 30000, 80: 40000 });
const MAX_FORWARD_OFFSET = 9999;
const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIpv4(value) {
  return IPV4_RE.test(String(value || ''));
}

function ipToInt(ip) {
  if (!isIpv4(ip)) throw new Error(`"${ip}" is not an IPv4 address`);
  return ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
}

function intToIp(n) {
  return [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join('.');
}

function prefixSize(prefix) {
  const p = Number(prefix);
  if (!Number.isInteger(p) || p < 8 || p > 30) throw new Error(`prefix /${prefix} must be between /8 and /30`);
  return 2 ** (32 - p);
}

// -> { network, broadcast, size } as integers, for the subnet holding `ip`.
function subnetOf(ip, prefix) {
  const size = prefixSize(prefix);
  const network = Math.floor(ipToInt(ip) / size) * size;
  return { network, broadcast: network + size - 1, size };
}

// 20 -> "255.255.240.0", for OpenWrt's netmask option.
function netmaskOf(prefix) {
  return intToIp(2 ** 32 - prefixSize(prefix));
}

function parseCidr(cidr) {
  const [ip, prefix = '32'] = String(cidr || '').trim().split('/');
  const p = Number(prefix);
  if (!isIpv4(ip) || !Number.isInteger(p) || p < 0 || p > 32) throw new Error(`"${cidr}" is not an IPv4 CIDR like 192.168.10.0/24`);
  const size = 2 ** (32 - p);
  return { network: Math.floor(ipToInt(ip) / size) * size, size, prefix: p };
}

function cidrContains(cidr, ip) {
  const { network, size } = parseCidr(cidr);
  const n = ipToInt(ip);
  return n >= network && n < network + size;
}

function inSubnet(ip, subnetIp, prefix) {
  if (!isIpv4(ip)) return false;
  const { network, broadcast } = subnetOf(subnetIp, prefix);
  const n = ipToInt(ip);
  return n > network && n < broadcast;
}

function offsetOf(ip, subnetIp, prefix) {
  return ipToInt(ip) - subnetOf(subnetIp, prefix).network;
}

function addressAt(offset, subnetIp, prefix) {
  return intToIp(subnetOf(subnetIp, prefix).network + offset);
}

// The outside ports a node gets on the gateway, or {} when its offset is too
// large for the scheme (the caller reports that rather than guessing ports).
function forwardPorts(ip, subnetIp, prefix, services = Object.keys(FORWARD_BASES)) {
  const offset = offsetOf(ip, subnetIp, prefix);
  if (offset < 1 || offset > MAX_FORWARD_OFFSET) return {};
  const ports = {};
  for (const service of services) {
    const base = FORWARD_BASES[service];
    if (base) ports[service] = base + offset;
  }
  return ports;
}

// First free address in [start, start + limit) by offset, skipping `taken`
// (a Set of dotted strings). Deterministic, so a re-run picks the same one.
function firstFree(subnetIp, prefix, start, limit, taken) {
  for (let offset = start; offset < start + limit; offset++) {
    const ip = addressAt(offset, subnetIp, prefix);
    if (!taken.has(ip)) return ip;
  }
  return null;
}

module.exports = {
  FORWARD_BASES,
  MAX_FORWARD_OFFSET,
  isIpv4,
  ipToInt,
  intToIp,
  subnetOf,
  netmaskOf,
  parseCidr,
  cidrContains,
  inSubnet,
  offsetOf,
  addressAt,
  forwardPorts,
  firstFree,
};
