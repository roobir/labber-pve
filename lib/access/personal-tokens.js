// Personal API tokens: each signed-in user makes their own, for scripts and
// for Claude (the labber MCP tools). A token acts as that user with that
// user's role, sent as `Authorization: Bearer lbp_<id>_<secret>` on any /api
// route (lib/access/token-auth.js). Separate from the relay tokens
// (lib/api-tokens.js), which only reach device APIs through /api/relay.
//
// Lifetime: at most 90 days for local accounts, whose role is read live on
// every request (a role change or removal applies at once); at most 7 days
// for RADIUS users, whose role is the one Radish gave at sign-in, kept with
// the token because labber cannot ask Radish again without their password.
// Only a SHA-256 of the secret is stored: the secret is 32 random bytes, so a
// slow hash adds nothing, and verifying runs on every API call.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { writeFileAtomic, readJsonOrDefault } = require('../atomic-write');

const DIR = path.join(process.env.LABS_DIR || '/labs', '.config');
const FILE = path.join(DIR, 'personal-tokens.json');
const MAX_DAYS = { local: 90, radius: 7 };
const PER_USER = 10;
const TOKEN_RE = /^lbp_([0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;
const DAY_MS = 86400000;

let cached = null;
const load = () => (cached || (cached = readJsonOrDefault(FILE, () => [])));
const persist = () => {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  writeFileAtomic(FILE, JSON.stringify(cached, null, 2), { mode: 0o600 });
};
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
// RADIUS tokens made before 0.7.2 could last 30 days: the 7-day cap counts
// from when each was made, so those end early too, without being rewritten.
const expiresMs = (t) => Math.min(Date.parse(t.expiresAt), t.source === 'radius' ? Date.parse(t.createdAt) + MAX_DAYS.radius * DAY_MS : Infinity);
const publicView = ({ hash, ...rest }) => ({ ...rest, expiresAt: new Date(expiresMs(rest)).toISOString(), expired: expiresMs(rest) <= Date.now() });

function listFor(username) {
  return load().filter((t) => username === null || t.username === username).map(publicView);
}

// owner: { username, source: 'local' | 'radius', role }. Returns the record
// plus `token`, the only time the secret is ever shown.
function create(owner, { label, days }) {
  const name = String(label || '').trim();
  if (!/^[^\x00-\x1f]{1,64}$/.test(name)) throw new Error('Give the token a label of 1-64 characters (what or who uses it)');
  const max = MAX_DAYS[owner.source] || MAX_DAYS.local;
  const lifetime = days === undefined ? max : Number(days);
  if (!Number.isInteger(lifetime) || lifetime < 1 || lifetime > max) throw new Error(`Days must be 1-${max} for ${owner.source === 'radius' ? 'RADIUS' : 'local'} accounts`);
  const mine = load().filter((t) => t.username === owner.username && expiresMs(t) > Date.now());
  if (mine.length >= PER_USER) throw new Error(`At most ${PER_USER} live tokens per user -- revoke one first`);
  const id = crypto.randomBytes(6).toString('hex');
  const secret = crypto.randomBytes(32).toString('base64url');
  const record = {
    id, username: owner.username, label: name, source: owner.source,
    role: owner.source === 'radius' ? owner.role : undefined,
    createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + lifetime * DAY_MS).toISOString(), lastUsedAt: null,
    hash: sha256(secret),
  };
  load().push(record);
  persist();
  return { ...publicView(record), token: `lbp_${id}_${secret}` };
}

function revoke(id, { username = null } = {}) {
  const list = load();
  const index = list.findIndex((t) => t.id === id && (username === null || t.username === username));
  if (index === -1) throw new Error('No such token');
  list.splice(index, 1);
  persist();
}

// -> the stored record for a valid, unexpired token, or null.
function verify(raw) {
  const match = TOKEN_RE.exec(String(raw || ''));
  if (!match) return null;
  const record = load().find((t) => t.id === match[1]);
  if (!record || expiresMs(record) <= Date.now()) return null;
  const expected = Buffer.from(record.hash, 'hex');
  if (!crypto.timingSafeEqual(expected, Buffer.from(sha256(match[2]), 'hex'))) return null;
  // Saved at most once a minute, so a busy client does not rewrite the file on every call.
  if (!record.lastUsedAt || Date.now() - Date.parse(record.lastUsedAt) > 60000) {
    record.lastUsedAt = new Date().toISOString();
    persist();
  }
  return record;
}

// Removing a user removes their tokens with them.
function revokeAllFor(username) {
  cached = load().filter((t) => t.username !== username);
  persist();
}

module.exports = { listFor, create, revoke, verify, revokeAllFor, MAX_DAYS };
