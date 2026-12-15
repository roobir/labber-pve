// Settings -> Authentication: the RADIUS server (Radish) dashboard sign-in
// asks first when it is on, which reply value means which role, and when a
// local account may still be used (localFallback):
//   always       Radish rejected or did not answer -> try the local password
//   unreachable  only when no Radish server answered (break-glass)
//   off          Radish only; local accounts work only while RADIUS is off
// Saved as LABS_DIR/.config/auth.json, mode 0600 -- same "not
// encrypted at rest but not world-readable" posture as config-store.js, and
// like it, the shared secret never goes back to the browser.
const fs = require('fs');
const path = require('path');
const { writeFileAtomic, readJsonOrDefault } = require('../atomic-write');
const { parseServers } = require('../radius/client');
const { ROLES } = require('./roles');

const CONFIG_DIR = path.join(process.env.LABS_DIR || '/labs', '.config');
const CONFIG_PATH = path.join(CONFIG_DIR, 'auth.json');
const SECRET_MASK = '••••••••';
const ROLE_ATTRIBUTES = ['Class', 'Filter-Id'];
const FALLBACKS = ['always', 'unreachable', 'off'];

const DEFAULTS = {
  enabled: false,
  servers: '',
  secret: '',
  timeoutSeconds: 3,
  nasIdentifier: 'labber-pve',
  roleAttribute: 'Class',
  localFallback: 'always',
  roleValues: { admin: 'labber-admin', operator: 'labber-operator', readonly: 'labber-readonly' },
};

let cached = null;

function get() {
  if (!cached) {
    const saved = readJsonOrDefault(CONFIG_PATH, () => ({})) || {};
    const radius = saved.radius || {};
    cached = { radius: { ...DEFAULTS, ...radius, roleValues: { ...DEFAULTS.roleValues, ...(radius.roleValues || {}) } } };
  }
  return cached;
}

function getSafe() {
  const { radius } = get();
  return { radius: { ...radius, secret: radius.secret ? SECRET_MASK : '' }, roleAttributes: ROLE_ATTRIBUTES, fallbacks: FALLBACKS };
}

const text = (value, name, max = 253) => {
  const out = String(value == null ? '' : value).trim();
  if (out.length > max) throw new Error(`${name} is longer than ${max} characters`);
  return out;
};

// Merges a Settings save over what is stored; a masked or empty secret keeps the saved one.
function resolve(body) {
  const current = get().radius;
  const input = (body && body.radius) || {};
  const next = {
    enabled: input.enabled === true,
    servers: text(input.servers, 'RADIUS servers', 500),
    secret: !input.secret || input.secret === SECRET_MASK ? current.secret : text(input.secret, 'Shared secret', 128),
    timeoutSeconds: Number(input.timeoutSeconds) || DEFAULTS.timeoutSeconds,
    nasIdentifier: text(input.nasIdentifier, 'NAS-Identifier') || DEFAULTS.nasIdentifier,
    roleAttribute: ROLE_ATTRIBUTES.includes(input.roleAttribute) ? input.roleAttribute : DEFAULTS.roleAttribute,
    localFallback: FALLBACKS.includes(input.localFallback) ? input.localFallback : DEFAULTS.localFallback,
    roleValues: {},
  };
  if (!(next.timeoutSeconds >= 1 && next.timeoutSeconds <= 30)) throw new Error('Timeout must be 1-30 seconds');
  const servers = parseServers(next.servers);
  if (servers.length > 3) throw new Error('At most 3 RADIUS servers');
  if (next.enabled && !servers.length) throw new Error('Add at least one RADIUS server, or turn RADIUS off');
  if (next.enabled && !next.secret) throw new Error('Set the shared secret, or turn RADIUS off');
  const roleValues = input.roleValues || {};
  for (const role of ROLES) {
    next.roleValues[role] = text(roleValues[role], `The ${role} value`) || current.roleValues[role];
  }
  if (new Set(Object.values(next.roleValues)).size !== ROLES.length) throw new Error('Each role needs its own value');
  return next;
}

function save(body) {
  const radius = resolve(body);
  fs.mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  writeFileAtomic(CONFIG_PATH, JSON.stringify({ radius }, null, 2), { mode: 0o600 });
  cached = { radius };
  return getSafe();
}

module.exports = { get, getSafe, resolve, save, SECRET_MASK };
