// Dashboard sign-in through RADIUS (Radish). Radish decides who may sign in
// and which role they get: the accepting profile returns the role in the
// configured attribute (Class by default), e.g. Class = labber-operator. An
// Access-Accept without a recognised role value is treated as a refusal, so a
// Radish policy that forgets the role can never hand out access by accident.
// When the reply carries several role values the highest one wins.
const { accessRequest } = require('../radius/client');
const { CODE } = require('../radius/packet');
const { ROLES } = require('./roles');

const USERNAME = /^[A-Za-z0-9_.@\\-]{1,64}$/;

function roleFrom(attributes, settings) {
  const values = attributes.filter((a) => a.name === settings.roleAttribute).map((a) => String(a.value).trim());
  const granted = ROLES.filter((role) => values.includes(settings.roleValues[role]));
  return granted.length ? granted[granted.length - 1] : null;
}

// -> { ok, role?, reason, server?, attributes? }. reason is for the audit log
// and the Settings test button, never for the sign-in page.
async function authenticate(settings, username, password, { callingStation } = {}) {
  if (!settings.enabled) return { ok: false, reason: 'RADIUS is off' };
  if (!USERNAME.test(username || '')) return { ok: false, reason: 'username not allowed for RADIUS' };
  if (Buffer.byteLength(password || '') > 128) return { ok: false, reason: 'password longer than RADIUS allows (128 bytes)' };
  const attributes = [['User-Name', username], ['User-Password', password], ['NAS-Identifier', settings.nasIdentifier], ['Service-Type', 8]];
  if (callingStation) attributes.push(['Calling-Station-Id', callingStation]);
  let reply;
  try {
    reply = await accessRequest({ servers: settings.servers, secret: settings.secret, attributes, timeoutMs: settings.timeoutSeconds * 1000 });
  } catch (error) {
    return { ok: false, unreachable: true, reason: error.message };
  }
  const message = reply.attributes.filter((a) => a.name === 'Reply-Message').map((a) => a.value).join(' ');
  const shown = reply.attributes.filter((a) => a.name !== 'Reply-Message');
  if (reply.code !== CODE.ACCESS_ACCEPT) {
    const what = reply.code === CODE.ACCESS_CHALLENGE ? 'challenge (not supported)' : 'reject';
    return { ok: false, server: reply.server, attributes: shown, reason: `Access-${what}${message ? `: ${message}` : ''}` };
  }
  const role = roleFrom(reply.attributes, settings);
  if (!role) {
    return { ok: false, server: reply.server, attributes: shown, reason: `Access-Accept without a role: no ${settings.roleAttribute} value matched` };
  }
  return { ok: true, role, server: reply.server, attributes: shown, reason: 'Access-Accept' };
}

module.exports = { authenticate, roleFrom };
