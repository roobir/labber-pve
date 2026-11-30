// Rows for "nodes & access" and "DHCP leases": twins sharing a MAC show which
// VM is really running, and release is offered only where it does something.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const views = require('../lib/mgmt-net/view-rows');

const settings = { forwards: { enabled: false, services: [], allowedSources: [] }, upstream: { ip: '192.168.10.205' }, lab: { ip: '10.99.0.1', prefix: 20 } };
const MAC = '02:52:d8:0c:8b:2d';
const list = [
  { key: 'f5-prod-test/f5-kvm-01/net0', lab: 'f5-prod-test', node: 'f5-kvm-01', mac: MAC, ip: '10.99.0.12', active: true },
  { key: 'smoke/node1/net0', lab: 'smoke', node: 'node1', mac: MAC, ip: '10.99.0.12', active: true },
  { key: 'gone/n1/net0', lab: 'gone', node: 'n1', mac: 'bc:24:11:8e:be:1a', ip: '10.99.0.10', active: false },
];
const leases = [
  { mac: MAC, ip: '10.99.0.12', hostname: 'f5-prod-test-f5-kvm-01' },
  { mac: 'bc:24:11:8e:be:1a', ip: '10.99.0.10', hostname: 'gone-n1' },
  { mac: 'aa:bb:cc:dd:ee:ff', ip: '10.99.7.208', hostname: '' },
];
const vm = new Map([['f5-prod-test/f5-kvm-01', 'stopped'], ['smoke/node1', 'running']]);

test('twins: only the running VM is "leased"; the stopped one says so', () => {
  const rows = views.reservationRows(list, leases, vm, settings);
  assert.deepEqual(rows.map((r) => [r.key, r.state]), [
    ['f5-prod-test/f5-kvm-01/net0', 'stopped'], ['smoke/node1/net0', 'leased'], ['gone/n1/net0', 'parked'],
  ]);
});

test('a running node holding another address is wrong-ip; none yet is waiting', () => {
  const rows = views.reservationRows([list[1]], [{ mac: MAC, ip: '192.168.50.187' }], vm, settings);
  assert.equal(rows[0].state, 'wrong-ip');
  assert.equal(views.reservationRows([list[1]], [], vm, settings)[0].state, 'waiting');
});

test('leases list every owner with its VM state; release only without an active owner', () => {
  const rows = views.leaseRows(leases, list, vm);
  assert.deepEqual(rows[0].owners.map((o) => [o.key, o.vm]), [['f5-prod-test/f5-kvm-01/net0', 'stopped'], ['smoke/node1/net0', 'running']]);
  assert.deepEqual(rows.map((r) => r.releasable), [false, true, true], 'reserved: no; parked owner: yes; dynamic: yes');
});
