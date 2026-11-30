// The rows behind Settings -> Lab mgmt network -> "nodes & access" and
// "DHCP leases" (routes/mgmt-net-data.js). Pure, so the states are tested.
//
// Reservation state, per lab node -- which VM is actually running matters,
// because labs that share a MAC (one licensed node in several lab files) share
// one address and only one of them may run:
//   parked     lab destroyed / node off the managed network; address remembered
//   leased     VM running and holding its reserved address
//   wrong-ip   VM running but holding another address (it has not renewed yet)
//   waiting    VM running, no lease yet (booting, or a static address inside)
//   stopped    VM deployed but not running -- the address is free for a twin
// A lease is "releasable" only when no active reservation owns its MAC: the
// gateway would hand a reserved address straight back to the same device.
const { accessFor } = require('./access');

// vmState: Map("lab/node" -> 'running' | 'stopped' | ...), from deploy state + Proxmox.
function reservationRows(list, leases, vmState, settings) {
  const leaseOf = new Map(leases.map((l) => [l.mac, l]));
  return list.map((r) => {
    const lease = leaseOf.get(r.mac);
    const vm = r.manual ? 'running' : vmState.get(`${r.lab}/${r.node}`) || 'unknown';
    let state;
    if (!r.active) state = 'parked';
    else if (vm !== 'running' && !r.manual) state = 'stopped';
    else if (!lease) state = 'waiting';
    else state = lease.ip === r.ip ? 'leased' : 'wrong-ip';
    return {
      ...r, vm, state,
      leaseIp: lease ? lease.ip : null,
      leaseExpiresAt: lease ? lease.expiresAt : null,
      access: r.active ? accessFor(r.ip, settings) : {},
    };
  });
}

function leaseRows(leases, list, vmState) {
  return leases.map((l) => {
    const owners = list.filter((r) => r.mac === l.mac).map((r) => ({
      key: r.key,
      active: !!r.active,
      vm: r.manual ? 'manual' : r.active ? vmState.get(`${r.lab}/${r.node}`) || 'unknown' : 'parked',
    }));
    return { ...l, owners, releasable: !owners.some((o) => o.active) };
  });
}

module.exports = { reservationRows, leaseRows };
