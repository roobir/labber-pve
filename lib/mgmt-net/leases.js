// Watches the gateway: every POLL_MS (only while the managed network is
// ready) it reads the DHCP lease file over SSH and turns the difference into
// events -- a node getting its address, a lease moving or expiring, an
// unknown device appearing -- and keeps the latest list for Settings ->
// Lab management network -> Leases. Also the gateway's health signal: the
// status line shows when it last answered and the last error.
const mgmtSettings = require('./settings');
const reservations = require('./reservations');
const ubus = require('./ubus');
const events = require('./events');

const POLL_MS = Number(process.env.MGMT_LEASE_POLL_MS) || 15000;

const status = { leases: [], lastOkAt: null, lastError: null, lastErrorAt: null };
let previous = null; // Map mac -> lease, null until the first successful read
let timer = null;
let polling = false;

function describe(mac) {
  const r = reservations.list().find((e) => e.mac === mac);
  return r ? (r.manual ? r.key : `${r.lab}/${r.node}`) : 'unreserved device';
}

function diff(leases) {
  const now = new Map(leases.map((l) => [l.mac, l]));
  if (previous) {
    for (const [mac, lease] of now) {
      const before = previous.get(mac);
      if (!before) events.record('lease.new', `${describe(mac)} (${mac}) took ${lease.ip}${lease.hostname ? ` as ${lease.hostname}` : ''}`, { detail: lease });
      else if (before.ip !== lease.ip) events.record('lease.changed', `${describe(mac)} (${mac}) moved ${before.ip} -> ${lease.ip}`, { level: 'warn', detail: lease });
    }
    for (const [mac, lease] of previous) {
      if (!now.has(mac)) events.record('lease.gone', `${describe(mac)} (${mac}) no longer holds ${lease.ip}`, { detail: lease });
    }
  }
  previous = now;
}

async function pollOnce() {
  const ready = mgmtSettings.readiness();
  if (!ready.ready) {
    previous = null;
    return status;
  }
  const target = { host: ready.settings.upstream.ip, hostKey: ready.gateway.hostKey };
  try {
    const leases = await ubus.readLeases(target);
    diff(leases);
    const reserved = new Map(reservations.list().map((r) => [r.mac, r]));
    status.leases = leases.map((l) => ({ ...l, reservation: reserved.get(l.mac)?.key || null }));
    if (status.lastError) events.record('gateway.recovered', 'the gateway answers again');
    status.lastOkAt = new Date().toISOString();
    status.lastError = null;
  } catch (err) {
    if (status.lastError !== err.message) events.record('gateway.unreachable', `cannot read leases from the gateway: ${err.message}`, { level: 'error' });
    status.lastError = err.message;
    status.lastErrorAt = new Date().toISOString();
  }
  return status;
}

async function tick() {
  if (polling) return;
  polling = true;
  try {
    await pollOnce();
  } catch (err) {
    console.error(`mgmt-net lease poll: ${err.message}`);
  } finally {
    polling = false;
  }
}

function start() {
  if (timer) return;
  timer = setInterval(tick, POLL_MS);
  timer.unref();
}

const getStatus = () => status;

module.exports = { start, pollOnce, getStatus, POLL_MS };
