// A pretend labber gateway (the OpenWrt VM behind Settings -> Lab management
// network) for the demo: lib/mgmt-net/ssh-connection's exec is replaced by a
// tiny emulator that answers the commands labber sends -- ubus system board,
// the safety and firewall probes, uci show / uci batch on an in-memory uci
// store, the DHCP lease file (every reserved node holds its lease) and the
// diagnostics. Nothing leaves the process.
const fs = require('fs');
const path = require('path');
const ssh = require('../lib/mgmt-net/ssh-connection');
const reservations = require('../lib/mgmt-net/reservations');

const uci = new Map(); // "dhcp.lbr_x" -> "host", "dhcp.lbr_x.mac" -> "'02:..'"

function applyBatch(script) {
  for (const line of String(script).split('\n').filter(Boolean)) {
    const [verb, rest] = [line.slice(0, line.indexOf(' ')), line.slice(line.indexOf(' ') + 1)];
    const eq = rest.indexOf('=');
    const key = eq === -1 ? rest : rest.slice(0, eq);
    const value = eq === -1 ? '' : rest.slice(eq + 1);
    if (verb === 'delete') for (const k of [...uci.keys()]) if (k === key || k.startsWith(`${key}.`)) uci.delete(k);
    if (verb === 'set') uci.set(key, value);
    if (verb === 'add_list') uci.set(key, uci.has(key) ? `${uci.get(key)} ${value}` : value);
  }
}

const show = (prefix) => [...uci.entries()].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => `${k}=${v}`).join('\n');
const forwards = () => [...uci.entries()].filter(([k, v]) => /^firewall\.lbr_f_[^.]+$/.test(k) && v === 'redirect').length;

function leases() {
  const until = Math.floor(Date.now() / 1000) + 12 * 3600;
  return reservations.list().filter((r) => r.mac && r.ip && r.active !== false)
    .map((r) => `${until} ${r.mac} ${r.ip} ${r.hostname || '*'} *`).join('\n');
}

function answer(command, stdin) {
  if (command === 'uci batch') return applyBatch(stdin), '';
  if (command.startsWith('ubus call system board')) return JSON.stringify({ hostname: 'labber-gw', model: 'QEMU Standard PC', release: { description: 'OpenWrt 24.10.4' } });
  if (command.includes('proto=$(uci')) return `proto=static wanignore=1 nodhcp=1 forwarding=0 dnsmasq=up leases=${leases().split('\n').filter(Boolean).length} outnat=0`;
  if (command.includes('dnat=$(nft')) return `dnat=${forwards()} snat=0 out=0`;
  if (command.startsWith('uci show dhcp; uci show firewall')) return `${show('dhcp.')}\n${show('firewall.')}`;
  if (command.startsWith("uci show firewall | grep '^firewall\\.lbr_'")) return show('firewall.lbr_') || '(none)';
  if (command.startsWith("uci show dhcp | grep '^dhcp\\.lbr_'")) return show('dhcp.lbr_') || '(none)';
  if (command.includes('/tmp/dhcp.leases')) return leases();
  if (command.startsWith('ip -4 -br addr')) return 'lo    UNKNOWN  127.0.0.1/8\nwan   UP       198.51.100.20/24\nlan   UP       10.99.0.1/20';
  if (command.startsWith('ip -4 route')) return 'default via 198.51.100.1 dev wan\n10.99.0.0/20 dev lan scope link\n198.51.100.0/24 dev wan scope link';
  if (command.startsWith('logread')) return 'daemon.info dnsmasq-dhcp: DHCPACK(lan) 10.99.0.10 02:00:00:23:2a:00 panorama';
  return '';
}

function installFakeGateway(labsDir) {
  ssh.exec = async (target, command, { stdin } = {}) => ({ code: 0, stdout: `${answer(command, stdin)}\n`, stderr: '' });
  ssh.forwardOut = async () => { throw new Error('the demo gateway has no real network behind it'); };
  ssh.close = () => {};
  // Settings saved and a gateway "deployed" with a pinned key, as after a
  // real deploy from Settings -> Lab management network.
  const dir = path.join(labsDir, '.config');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'mgmt-network.json'), JSON.stringify({
    enabled: true,
    gateway: { templateVersion: '24.10.4', vmid: 120, cores: 1, memory: 256 },
    upstream: { bridge: 'vmbr1', ip: '198.51.100.20', prefix: 24, gateway: '198.51.100.1' },
    lab: { bridge: 'lbrmgmt', ip: '10.99.0.1', prefix: 20, reservedStart: 10, reservedLimit: 1990, dhcpStart: 2000, dhcpLimit: 2000, leaseTime: '12h' },
    labberSources: ['198.51.100.5/32'],
    forwards: { enabled: true, services: [22, 443], allowedSources: ['198.51.100.0/24'] },
  }, null, 2));
  const now = new Date().toISOString();
  fs.writeFileSync(path.join(dir, 'mgmt-gateway.json'), JSON.stringify({ vmid: 120, phase: 'ready', deployedAt: now, deployedBy: 'demo', readyAt: now, hostKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIDemoDemoDemoDemoDemoDemoDemoDemoDemoDemo0' }, null, 2));
}

module.exports = { installFakeGateway };
