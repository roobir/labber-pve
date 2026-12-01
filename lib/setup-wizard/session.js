// The one setup-wizard session this labber may hold at a time. It owns the
// temporary admin client (admin-client.js) and wipes it -- closing the
// connection and forgetting ticket, token and password -- when the wizard is
// applied, cancelled, or left idle past its lifetime. Nothing here is ever
// written to disk: a restart simply ends the session.
//
// Protections that live here:
// - one owner: only the labber user who started it can use or extend it;
//   anyone may see that it is in use, by whom and until when.
// - a hard lifetime (15 min from login, not extended by activity) so admin
//   access never lingers in a forgotten browser tab.
// - a failed-login budget across all users (5 per 15 min), so the wizard
//   can't be used to guess the Proxmox root password.
// - a certificate-probe budget (30 per 15 min), since a probe dials any
//   host and port the browser names.

const LIFETIME_MS = 15 * 60 * 1000;
const FAIL_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_PROBES = 30; // per FAIL_WINDOW_MS, across all users

let current = null; // { owner, client, startedAt, expiresAt, info, timer }
let pendingTfa = null; // { owner, host, dispatcher, username, challenge, password, expiresAt }
let failures = [];
let probes = [];

function now() { return Date.now(); }

function wipePendingTfa() {
  if (pendingTfa && pendingTfa.dispatcher) pendingTfa.dispatcher.close().catch(() => {});
  pendingTfa = null;
}

function end() {
  if (current) {
    clearTimeout(current.timer);
    current.client.close();
  }
  current = null;
  wipePendingTfa();
}

function status() {
  if (current && current.expiresAt <= now()) end();
  if (!current) return { active: false };
  return { active: true, owner: current.owner, expiresAt: new Date(current.expiresAt).toISOString(), ...current.info };
}

// Throws when someone else holds the wizard, so a second user can't take
// over (or read discovery from) another person's admin session.
function assertFree(owner) {
  const s = status();
  if (s.active && s.owner !== owner) {
    const err = new Error(`The setup wizard is in use by ${s.owner} until ${s.expiresAt}`);
    err.status = 409;
    throw err;
  }
}

function require_(owner) {
  const s = status();
  if (!s.active) {
    const err = new Error('No setup wizard session -- sign in with the Proxmox admin account first (it ends after 15 minutes)');
    err.status = 401;
    throw err;
  }
  if (s.owner !== owner) {
    const err = new Error(`The setup wizard is in use by ${s.owner}`);
    err.status = 409;
    throw err;
  }
  return current;
}

function begin(owner, client, info) {
  end();
  const startedAt = now();
  const expiresAt = startedAt + LIFETIME_MS;
  const timer = setTimeout(end, LIFETIME_MS);
  if (timer.unref) timer.unref();
  current = { owner, client, startedAt, expiresAt, info, timer };
  return status();
}

function setPendingTfa(owner, data) {
  wipePendingTfa();
  pendingTfa = { owner, ...data, expiresAt: now() + 5 * 60 * 1000 };
}

function takePendingTfa(owner) {
  if (!pendingTfa || pendingTfa.owner !== owner || pendingTfa.expiresAt <= now()) {
    wipePendingTfa();
    throw Object.assign(new Error('The second-factor step expired -- sign in again'), { status: 401 });
  }
  const taken = pendingTfa;
  pendingTfa = null; // one try per challenge; the dispatcher now belongs to the caller
  return taken;
}

function assertLoginAllowed() {
  failures = failures.filter((t) => t > now() - FAIL_WINDOW_MS);
  if (failures.length >= MAX_FAILURES) {
    const retry = Math.ceil((failures[0] + FAIL_WINDOW_MS - now()) / 60000);
    throw Object.assign(new Error(`Too many failed Proxmox admin logins -- try again in ${retry} min`), { status: 429 });
  }
}

function recordFailure() { failures.push(now()); }

// Certificate probes (tls-probe.js) open a TLS connection to whatever host and
// port the browser names, so they get a budget of their own.
function assertProbeAllowed() {
  probes = probes.filter((t) => t > now() - FAIL_WINDOW_MS);
  if (probes.length >= MAX_PROBES) throw Object.assign(new Error('Too many certificate checks -- wait a few minutes and try again'), { status: 429 });
  probes.push(now());
}

// Tests only: reset module state between cases.
function resetForTests() { end(); failures = []; probes = []; }

module.exports = {
  LIFETIME_MS, begin, end, status, assertFree, require: require_,
  setPendingTfa, takePendingTfa, assertLoginAllowed, recordFailure, assertProbeAllowed, resetForTests,
};
