// Address math and the port-forward scheme of the managed lab network.
const test = require('node:test');
const assert = require('node:assert/strict');
const addr = require('../lib/mgmt-net/addressing');

test('offsets and forwarded ports: last digits match the node address', () => {
  assert.equal(addr.offsetOf('10.99.0.123', '10.99.0.1', 20), 123);
  assert.equal(addr.offsetOf('10.99.1.5', '10.99.0.1', 20), 261);
  assert.deepEqual(addr.forwardPorts('10.99.0.123', '10.99.0.1', 20), { 22: 20123, 443: 30123, 80: 40123 });
  assert.deepEqual(addr.forwardPorts('10.99.0.12', '10.99.0.1', 20, [443]), { 443: 30012 });
});

test('forwards stop at offset 9999 instead of producing clashing ports', () => {
  assert.deepEqual(addr.forwardPorts('10.99.39.16', '10.99.0.1', 16), {}); // offset 10000
  assert.deepEqual(addr.forwardPorts('10.99.39.15', '10.99.0.1', 16), { 22: 29999, 443: 39999, 80: 49999 });
});

test('netmask, subnet membership and CIDRs', () => {
  assert.equal(addr.netmaskOf(20), '255.255.240.0');
  assert.equal(addr.netmaskOf(24), '255.255.255.0');
  assert.equal(addr.inSubnet('10.99.15.254', '10.99.0.1', 20), true);
  assert.equal(addr.inSubnet('10.99.16.1', '10.99.0.1', 20), false);
  assert.equal(addr.inSubnet('10.99.0.0', '10.99.0.1', 20), false, 'network address is not a host');
  assert.equal(addr.cidrContains('192.168.10.0/24', '192.168.10.77'), true);
  assert.throws(() => addr.parseCidr('192.168.10.0/33'), /not an IPv4 CIDR/);
  assert.throws(() => addr.ipToInt('300.1.1.1'), /not an IPv4/);
});

test('firstFree is deterministic and skips taken addresses', () => {
  const taken = new Set(['10.99.0.10', '10.99.0.11']);
  assert.equal(addr.firstFree('10.99.0.1', 20, 10, 5, taken), '10.99.0.12');
  assert.equal(addr.firstFree('10.99.0.1', 20, 10, 2, taken), null);
});
