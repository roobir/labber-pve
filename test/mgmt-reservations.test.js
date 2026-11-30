// labber's reservation store: stable addresses per lab node, MAC clashes,
// parking on destroy, manual entries and the dry-run preview.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const reservations = require('../lib/mgmt-net/reservations');

const settings = { lab: { ip: '10.99.0.1', prefix: 20, reservedStart: 10, reservedLimit: 5 } };
const node = (n, mac) => ({ lab: 'lab1', node: n, iface: 'net0', mac });

test('reserving hands out the first free reserved address, and keeps it', () => {
  const a = reservations.reserveNode(node('fw1', 'BC:24:11:00:00:01'), settings);
  const b = reservations.reserveNode(node('fw2', 'bc:24:11:00:00:02'), settings);
  assert.equal(a.ip, '10.99.0.10');
  assert.equal(a.mac, 'bc:24:11:00:00:01', 'MAC stored lowercase');
  assert.equal(b.ip, '10.99.0.11');
  assert.equal(reservations.reserveNode(node('fw1', 'bc:24:11:00:00:01'), settings).ip, '10.99.0.10');
});

test('a redeploy with a new MAC keeps the node on the same address', () => {
  assert.equal(reservations.reserveNode(node('fw1', 'bc:24:11:00:00:99'), settings).ip, '10.99.0.10');
});

test('the same MAC in another lab shares that address (one gateway entry per MAC)', () => {
  const twin = reservations.reserveNode({ lab: 'lab-copy', node: 'fw2b', iface: 'net0', mac: 'BC:24:11:00:00:02' }, settings);
  assert.equal(twin.ip, '10.99.0.11', 'same IP as lab1/fw2');
  assert.deepEqual(twin.sharedWith, ['lab1/fw2/net0']);
  assert.deepEqual(twin.activeTwins, ['lab1/fw2/net0'], 'the other lab is deployed too -- deploy log warns');
  assert.ok(reservations.list().find((r) => r.key === 'lab1/fw2/net0').sharedWith.includes('lab-copy/fw2b/net0'));
  reservations.setLabActive('lab-copy', false);
  reservations.remove('lab-copy/fw2b/net0');
  assert.equal(reservations.list().find((r) => r.key === 'lab1/fw2/net0').sharedWith.length, 0);
});

test('a lab MAC that is reserved by hand is still refused', () => {
  reservations.addManual({ name: 'handmade', mac: 'aa:bb:cc:00:00:01', ip: '10.99.5.6' }, settings);
  assert.throws(() => reservations.reserveNode(node('fw9', 'aa:bb:cc:00:00:01'), settings), /reserved by hand as manual\/handmade/);
  assert.throws(() => reservations.addManual({ name: 'again', mac: 'bc:24:11:00:00:02', ip: '10.99.5.7' }, settings), /already reserved/);
  reservations.remove('manual/handmade');
});

test('destroy parks a lab: inactive, address remembered, deployed entries cannot be removed', () => {
  assert.throws(() => reservations.remove('lab1/fw2/net0'), /belongs to a deployed lab node/);
  assert.equal(reservations.setLabActive('lab1', false), 2);
  assert.ok(reservations.forLab('lab1').every((r) => !r.active));
  assert.equal(reservations.reserveNode(node('fw2', 'bc:24:11:00:00:02'), settings).ip, '10.99.0.11');
});

test('preview predicts addresses without saving', () => {
  const ips = reservations.preview(['lab2/a/net0', 'lab2/b/net0'], settings);
  assert.deepEqual(Object.values(ips), ['10.99.0.12', '10.99.0.13']);
  assert.equal(reservations.forLab('lab2').length, 0);
});

test('manual reservations: inside the subnet, no IP clash, removable', () => {
  assert.throws(() => reservations.addManual({ name: 'printer', mac: 'aa:bb:cc:dd:ee:01', ip: '10.100.0.5' }, settings), /not a usable address/);
  assert.throws(() => reservations.addManual({ name: 'printer', mac: 'aa:bb:cc:dd:ee:01', ip: '10.99.0.11' }, settings), /already reserved/);
  const m = reservations.addManual({ name: 'Jump Box', mac: 'aa:bb:cc:dd:ee:01', ip: '10.99.5.5' }, settings);
  assert.equal(m.key, 'manual/jump-box');
  reservations.remove('manual/jump-box');
});

test('a full reserved range says how to fix it', () => {
  for (let i = 3; i <= 5; i++) reservations.reserveNode(node(`n${i}`, `bc:24:11:00:01:0${i}`), settings);
  assert.throws(() => reservations.reserveNode(node('n6', 'bc:24:11:00:01:06'), settings), /reserved range is full/);
});
