// The exact uci commands labber sends to the gateway: only lbr_ sections,
// minimal diffs, and a sync that is a no-op once the gateway matches.
const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../lib/mgmt-net/openwrt-config');
const ubus = require('../lib/mgmt-net/ubus');

const settings = (forwardsEnabled) => ({
  lab: { ip: '10.99.0.1', prefix: 20 },
  forwards: { enabled: forwardsEnabled, services: [22, 443], allowedSources: ['192.168.20.0/24'] },
});
const fw1 = { key: 'lab1/fw1/net0', mac: 'bc:24:11:aa:bb:cc', ip: '10.99.0.12', hostname: 'lab1-fw1', active: true };

// What `uci show` prints back for a set of sections.
function show(sections) {
  const lines = [];
  for (const [key, s] of Object.entries(sections)) {
    lines.push(`${key}=${s.type}`);
    for (const [o, v] of Object.entries(s.options)) lines.push(`${key}.${o}=${[].concat(v).map((x) => `'${x}'`).join(' ')}`);
  }
  return lines.join('\n');
}

test('a reservation becomes one host section; forwards add one redirect per service', () => {
  assert.deepEqual(Object.keys(config.desiredSections([fw1], settings(false))), ['dhcp.lbr_h_bc2411aabbcc']);
  const withForwards = config.desiredSections([fw1], settings(true));
  assert.deepEqual(Object.keys(withForwards).sort(), ['dhcp.lbr_h_bc2411aabbcc', 'firewall.lbr_f_bc2411aabbcc_22', 'firewall.lbr_f_bc2411aabbcc_443', 'firewall.lbr_fwd_src']);
  const https = withForwards['firewall.lbr_f_bc2411aabbcc_443'].options;
  assert.equal(https.src_dport, '30012');
  assert.equal(https.dest_ip, '10.99.0.12');
  // fw4 takes ONE src_ip per redirect and skips the rule if given a list, so
  // allowed sources live in an ipset every forward references instead.
  assert.equal(https.src_ip, undefined);
  assert.equal(https.ipset, 'lbr_fwd_src');
  assert.deepEqual(withForwards['firewall.lbr_fwd_src'].options, { name: 'lbr_fwd_src', family: 'ipv4', match: ['src_net'], entry: ['192.168.20.0/24'] });
});

test('a forward left over with a src_ip list is rewritten to the ipset form on the next sync', () => {
  const desired = config.desiredSections([fw1], settings(true));
  const old = config.parseUciShow([
    'firewall.lbr_f_bc2411aabbcc_443=redirect',
    "firewall.lbr_f_bc2411aabbcc_443.src_ip='192.168.20.0/24' '10.0.0.0/8'",
  ].join('\n'));
  const diff = config.diffBatch(old, desired);
  assert.deepEqual(diff.changed, ['firewall.lbr_f_bc2411aabbcc_443']);
  assert.match(diff.batch, /^delete firewall\.lbr_f_bc2411aabbcc_443$/m);
});

test('a MAC shared by two deployed labs becomes one gateway entry', () => {
  const twin = { ...fw1, key: 'lab2/fw1/net0', hostname: 'lab2-fw1' };
  const sections = config.desiredSections([twin, fw1], settings(false));
  assert.deepEqual(Object.keys(sections), ['dhcp.lbr_h_bc2411aabbcc']);
  assert.equal(sections['dhcp.lbr_h_bc2411aabbcc'].options.name, 'lab1-fw1', 'deterministic: first key wins');
});

test('parked reservations are not on the gateway', () => {
  assert.deepEqual(config.desiredSections([{ ...fw1, active: false }], settings(true)), {});
});

test('bad values are refused before any command is built', () => {
  assert.throws(() => config.desiredSections([{ ...fw1, mac: "bc:24:11:aa:bb:cc'; reboot" }], settings(false)), /MAC/);
  assert.throws(() => config.desiredSections([{ ...fw1, hostname: 'a b' }], settings(false)), /DNS-safe/);
});

test('diff from empty adds; re-sync after applying is a no-op', () => {
  const desired = config.desiredSections([fw1], settings(true));
  const first = config.diffBatch({}, desired);
  assert.equal(first.added.length, 4);
  assert.match(first.batch, /^set dhcp\.lbr_h_bc2411aabbcc=host$/m);
  assert.match(first.batch, /^set firewall\.lbr_f_bc2411aabbcc_22\.ipset='lbr_fwd_src'$/m);
  assert.match(first.batch, /^add_list firewall\.lbr_fwd_src\.entry='192\.168\.20\.0\/24'$/m);
  assert.match(first.batch, /^add_list firewall\.lbr_fwd_src\.match='src_net'$/m);
  const parsed = config.parseUciShow(show(desired));
  assert.equal(config.diffBatch(parsed, desired).batch, '');
});

test('sections labber does not own are ignored, its stale ones removed', () => {
  const current = config.parseUciShow([
    "dhcp.lan=dhcp", "dhcp.lan.start='2000'",
    "firewall.labber_ssh=rule", "firewall.labber_ssh.dest_port='22'",
    "dhcp.lbr_h_001122334455=host", "dhcp.lbr_h_001122334455.ip='10.99.0.99'",
  ].join('\n'));
  assert.deepEqual(Object.keys(current), ['dhcp.lbr_h_001122334455']);
  const diff = config.diffBatch(current, {});
  assert.equal(diff.batch, 'delete dhcp.lbr_h_001122334455\n');
});

test('shell quoting and ubus command names', () => {
  assert.equal(ubus.shellQuote("it's"), "'it'\\''s'");
  assert.equal(ubus.ubusCommand('system', 'board'), "ubus call system board '{}'");
  assert.throws(() => ubus.ubusCommand('system; reboot', 'board'), /invalid ubus call/);
});

test('lease file parsing', () => {
  const leases = ubus.parseLeases('1767225600 BC:24:11:AA:BB:CC 10.99.0.12 lab1-fw1 01:bc:24\n0 aa:bb:cc:dd:ee:ff 10.99.7.208 * *\ngarbage\n');
  assert.deepEqual(leases.map((l) => [l.mac, l.ip, l.hostname]), [['bc:24:11:aa:bb:cc', '10.99.0.12', 'lab1-fw1'], ['aa:bb:cc:dd:ee:ff', '10.99.7.208', '']]);
  assert.equal(leases[1].expiresAt, null);
});

test('outbound NAT: allow rule to the destinations + SNAT to the upstream IP; anywhere omits dest_ip', () => {
  const base = { ...settings(false), upstream: { ip: '192.168.10.205' }, lab: { ip: '10.99.0.1', prefix: 20 } };
  assert.deepEqual(config.desiredSections([], { ...base, outbound: { enabled: false, destinations: [], dns: [] } }), {});
  const on = config.desiredSections([], { ...base, outbound: { enabled: true, destinations: ['192.168.10.10/32', '10.20.30.0/24'], dns: [] } });
  assert.deepEqual(on['firewall.lbr_out_fwd'].options, { name: 'lbr-outbound', src: 'lan', dest: 'wan', proto: 'all', family: 'ipv4', target: 'accept', dest_ip: ['192.168.10.10/32', '10.20.30.0/24'] });
  assert.deepEqual(on['firewall.lbr_out_snat'].options, { name: 'lbr-outbound-snat', src: 'wan', proto: 'all', family: 'ipv4', src_ip: '10.99.0.0/20', target: 'snat', snat_ip: '192.168.10.205' });
  const any = config.desiredSections([], { ...base, outbound: { enabled: true, destinations: ['0.0.0.0/0'], dns: [] } });
  assert.equal(any['firewall.lbr_out_fwd'].options.dest_ip, undefined);
  // a rule's single dest_ip still reads back as a list; a redirect's stays a string
  const parsed = config.parseUciShow(["firewall.lbr_out_fwd=rule", "firewall.lbr_out_fwd.dest_ip='10.20.30.0/24'", "firewall.lbr_f_x_443=redirect", "firewall.lbr_f_x_443.dest_ip='10.99.0.10'"].join('\n'));
  assert.deepEqual(parsed['firewall.lbr_out_fwd'].options.dest_ip, ['10.20.30.0/24']);
  assert.equal(parsed['firewall.lbr_f_x_443'].options.dest_ip, '10.99.0.10');
});
