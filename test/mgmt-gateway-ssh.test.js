// End to end against a fake OpenWrt SSH server (test/fake-openwrt.js): host
// key pinning, reservation sync over `uci batch`, lease reading, and an HTTP
// request to a lab node through the gateway tunnel.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { utils } = require('ssh2');
const { startFakeOpenwrt } = require('./fake-openwrt');

const MAC = 'bc:24:11:aa:bb:cc';
let fake;
let node;
let mods;

test.before(async () => {
  node = http.createServer((req, res) => res.end(`hello from the lab node ${req.url}`));
  await new Promise((resolve) => node.listen(0, '127.0.0.1', resolve));
  const keys = require('../lib/mgmt-net/keys');
  fake = await startFakeOpenwrt({ authorizedKey: keys.loadOrCreate().publicKey, tunnelPort: node.address().port });
  process.env.MGMT_GATEWAY_SSH_PORT = String(fake.port);
  mods = {
    settings: require('../lib/mgmt-net/settings'),
    reservations: require('../lib/mgmt-net/reservations'),
    sync: require('../lib/mgmt-net/gateway-sync'),
    leases: require('../lib/mgmt-net/leases'),
    tunnel: require('../lib/mgmt-net/tunnel-agent'),
    ssh: require('../lib/mgmt-net/ssh-connection'),
  };
  mods.settings.save({
    enabled: true,
    upstream: { bridge: 'vmbr0', ip: '127.0.0.1', prefix: 8, gateway: '127.0.0.2' },
    lab: { bridge: 'vmbr9999', ip: '10.99.0.1', prefix: 20 },
    labberSources: ['127.0.0.0/8'],
    forwards: { enabled: true, services: [22, 443], allowedSources: ['192.168.20.0/24'] },
  });
  mods.settings.setGateway({ vmid: 8999, hostKey: fake.hostKey, phase: 'ready' });
});

test.after(() => {
  mods.ssh.close();
  fake.close();
  node.close();
});

test('sync pushes a reservation + forwards, then is a no-op', async () => {
  mods.reservations.reserveNode({ lab: 'lab1', node: 'fw1', iface: 'net0', mac: MAC }, mods.settings.get());
  const first = await mods.sync.sync('test');
  assert.equal(first.changed, true);
  assert.equal(first.added.length, 4); // host + 2 forwards + the allowed-sources ipset
  assert.equal(fake.store['dhcp.lbr_h_bc2411aabbcc'], 'host');
  assert.equal(fake.store['dhcp.lbr_h_bc2411aabbcc.ip'], '10.99.0.10');
  assert.equal(fake.store['firewall.lbr_f_bc2411aabbcc_443.src_dport'], '30010');
  assert.equal(fake.store['firewall.lbr_f_bc2411aabbcc_443.ipset'], 'lbr_fwd_src');
  assert.deepEqual(fake.store['firewall.lbr_fwd_src.entry'], ['192.168.20.0/24']);
  assert.ok(fake.commands.includes('uci commit dhcp && uci commit firewall && /etc/init.d/dnsmasq reload && /etc/init.d/firewall reload'));
  assert.ok(fake.commands.some((c) => c.startsWith('echo "dnat=')), 'checks the forwards really loaded');
  const events = require('../lib/mgmt-net/events');
  assert.equal(events.list().filter((e) => e.kind === 'sync.forwards-not-loaded').length, 0);
  const before = fake.commands.length;
  assert.deepEqual(await mods.sync.sync('again'), { changed: false });
  assert.deepEqual(fake.commands.slice(before), ['uci show dhcp; uci show firewall'], 'second sync only reads');
});

test('outbound NAT on: allow rule + SNAT pushed and confirmed loaded; off removes them', async () => {
  const events = require('../lib/mgmt-net/events');
  mods.settings.save({ outbound: { enabled: true, destinations: ['192.168.10.10/32'], dns: [] } });
  const on = await mods.sync.sync('outbound on');
  assert.deepEqual(on.added.sort(), ['firewall.lbr_out_fwd', 'firewall.lbr_out_snat']);
  assert.equal(fake.store['firewall.lbr_out_snat.snat_ip'], '127.0.0.1');
  assert.equal(events.list().filter((e) => e.kind === 'sync.outbound-mismatch').length, 0);
  mods.settings.save({ outbound: { enabled: false, destinations: ['192.168.10.10/32'], dns: [] } });
  const off = await mods.sync.sync('outbound off');
  assert.deepEqual(off.removed.sort(), ['firewall.lbr_out_fwd', 'firewall.lbr_out_snat']);
});

test('leases are read and matched to the reservation', async () => {
  fake.gw.leases = `1767225600 ${MAC.toUpperCase()} 10.99.0.10 lab1-fw1 *\n`;
  const status = await mods.leases.pollOnce();
  assert.equal(status.lastError, null);
  assert.deepEqual(status.leases.map((l) => [l.ip, l.reservation]), [['10.99.0.10', 'lab1/fw1/net0']]);
});

test('a lab-subnet target goes through the gateway tunnel; others do not', async () => {
  assert.equal(mods.tunnel.agentFor('192.168.1.10'), null, 'outside the lab subnet: untouched');
  const agent = mods.tunnel.agentFor('10.99.0.10', 'http');
  const body = await new Promise((resolve, reject) => {
    http.get({ host: '10.99.0.10', port: 80, path: '/mgmt', agent }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => resolve(data));
    }).on('error', reject);
  });
  assert.equal(body, 'hello from the lab node /mgmt');
  assert.ok(fake.commands.includes('tunnel 10.99.0.10:80'));
  agent.destroy();
});

test('a gateway presenting another host key is refused', async () => {
  mods.ssh.close();
  const other = utils.generateKeyPairSync('ed25519').public.split(' ').slice(0, 2).join(' ');
  mods.settings.setGateway({ vmid: 8999, hostKey: other, phase: 'ready' });
  await assert.rejects(mods.sync.sync('wrong key'), /different SSH host key/);
  mods.settings.setGateway({ vmid: 8999, hostKey: fake.hostKey, phase: 'ready' });
});
