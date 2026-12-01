// The setup wizard's temporary admin connection to Proxmox: root@pam (or any
// admin) by password + optional TOTP, or an admin API token. It lives only in
// memory inside lib/setup-wizard/session.js and is never written to disk,
// logged or returned to the browser. After login the password is dropped
// unless the server will want it again as `confirmation-password` (setting
// the password of an existing labber user, PVE 8.2+).
//
// TLS: with certificate checks on, the normal CA check applies. With them off
// (self-signed homelab cert), every connection is pinned to the SHA-256
// fingerprint the person confirmed in the wizard (lib/setup-wizard/tls-probe.js),
// so a root password is never sent to a server nobody looked at.
const { request } = require('undici');
const { proxmoxDispatcher } = require('../proxmox-tls');

// Like labber's normal Proxmox connection (lib/proxmox-tls.js), except that
// with certificate checks off a confirmed fingerprint is required: a root
// password is never sent unpinned.
function pinnedDispatcher({ verifyTls, fingerprint }) {
  if (!verifyTls && !fingerprint) throw new Error('Certificate checks are off, so the server fingerprint must be confirmed first');
  return proxmoxDispatcher({ verifyTls, fingerprint });
}

function errorDetail(json, text) {
  if (json && json.errors) return JSON.stringify(json.errors);
  return (json && json.message) || text.slice(0, 200);
}

// Raw call; returns the whole JSON body ({ data, changes, ... }) because some
// checks need attributes next to `data` (pending network `changes`).
async function call(dispatcher, host, headers, method, path, params) {
  const url = new URL(`${host.replace(/\/+$/, '')}/api2/json${path}`);
  let body;
  if (params && (method === 'GET' || method === 'DELETE')) {
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) url.searchParams.set(k, v);
  } else if (params) {
    body = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) body.set(k, String(v));
  }
  const res = await request(url, {
    method,
    dispatcher,
    headers: { ...headers, ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
    body: body ? body.toString() : undefined,
  });
  const text = await res.body.text();
  let json = {};
  try { json = text ? JSON.parse(text) : {}; } catch (e) { json = { message: text }; }
  if (res.statusCode >= 400) {
    const err = new Error(`Proxmox ${method} ${path} -> ${res.statusCode}: ${errorDetail(json, text)}`);
    err.status = res.statusCode;
    throw err;
  }
  return json;
}

// First step of a password login. Returns { client } when done, or
// { needTfa: { username, challenge } } when the account has TOTP/recovery
// codes; finishTfa() then completes it with the code.
async function loginWithPassword({ host, verifyTls, fingerprint, username, password }) {
  const dispatcher = pinnedDispatcher({ verifyTls, fingerprint });
  const json = await call(dispatcher, host, {}, 'POST', '/access/ticket', { username, password });
  const data = json.data || {};
  if (data.NeedTFA) return { needTfa: { username: data.username || username, challenge: data.ticket }, dispatcher };
  return { client: ticketClient({ host, dispatcher, data, password }) };
}

async function finishTfa({ host, dispatcher, username, challenge, code, password }) {
  const kind = /^\d{6,8}$/.test(code) ? 'totp' : 'recovery';
  const json = await call(dispatcher, host, {}, 'POST', '/access/ticket', {
    username, 'tfa-challenge': challenge, password: `${kind}:${code}`,
  });
  return ticketClient({ host, dispatcher, data: json.data || {}, password });
}

function ticketClient({ host, dispatcher, data, password }) {
  const read = { Cookie: `PVEAuthCookie=${data.ticket}` };
  const write = { ...read, CSRFPreventionToken: data.CSRFPreventionToken };
  return makeClient({ host, dispatcher, read, write, identity: data.username, password });
}

function tokenClient({ host, verifyTls, fingerprint, tokenId, tokenSecret }) {
  const dispatcher = pinnedDispatcher({ verifyTls, fingerprint });
  const auth = { Authorization: `PVEAPIToken=${tokenId}=${tokenSecret}` };
  return makeClient({ host, dispatcher, read: auth, write: auth, identity: tokenId, isToken: true });
}

function makeClient({ host, dispatcher, read, write, identity, password, isToken = false }) {
  let secret = password;
  return {
    identity,
    isToken,
    raw: (method, path, params) => call(dispatcher, host, method === 'GET' ? read : write, method, path, params),
    async api(method, path, params) { return (await this.raw(method, path, params)).data; },
    // The password, for `confirmation-password` only; undefined for tokens.
    confirmationPassword: () => secret,
    close() { secret = undefined; dispatcher.close().catch(() => {}); },
  };
}

module.exports = { loginWithPassword, finishTfa, tokenClient, pinnedDispatcher, call };
