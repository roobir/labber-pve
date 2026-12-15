// The minimum role for every /api request, decided in one place so no route
// file has to remember its own check. Reads are open to every role except
// the few that reveal secrets or admin configuration; writes need operator
// when they are lab work, and admin for anything not listed (settings,
// templates, storage, backup, the mgmt gateway, user roles and removal), so a
// new route is admin-only until someone decides otherwise.
// test/access-policy.test.js pins the decision for every route.
const { atLeast, LABELS } = require('./roles');
const { roleOf } = require('./session-role');

const under = (prefix) => new RegExp(`^${prefix}(/|$)`);

// Admin only, whatever the method.
const ADMIN_ALWAYS = [
  under('/api/setup-wizard'), under('/api/relay-tokens'), under('/api/backup'),
  under('/api/settings/api'), under('/api/auth-settings'), under('/api/syslog-settings'), under('/api/mgmt-net/gateway'),
];
// Reads that show secrets, lab files with credentials, or who did what.
const OPERATOR_READS = [/^\/api\/store\/[^/]+$/, /^\/api\/labs\/[^/]+\/export$/, /^\/api\/audit/, /^\/api\/users$/];
// Writes a read-only user makes: "I'm looking at this lab", their own API
// tokens, and typing into a console (they can in the browser too).
const READONLY_WRITES = [/^\/api\/presence$/, under('/api/tokens'), /^\/api\/labs\/[^/]+\/nodes\/[^/]+\/console$/];
// Building and running labs. POST /api/users is here too; routes/users.js
// then limits which roles an operator may give out.
const OPERATOR_WRITES = [
  under('/api/labs'), under('/api/runbooks'), /^\/api\/runs$/, under('/api/store'), /^\/api\/bridges$/,
  under('/api/mgmt-net/reservations'), /^\/api\/mgmt-net\/leases\/release$/, /^\/api\/vms\/\d+\/config$/,
  /^\/api\/users$/,
];

const matches = (patterns, path) => patterns.some((pattern) => pattern.test(path));

function requiredRole(method, path) {
  if (matches(ADMIN_ALWAYS, path)) return 'admin';
  if (method === 'GET' || method === 'HEAD') return matches(OPERATOR_READS, path) ? 'operator' : 'readonly';
  if (matches(READONLY_WRITES, path)) return 'readonly';
  if (matches(OPERATOR_WRITES, path)) return 'operator';
  return 'admin';
}

// Express middleware, mounted after the session. Requests without a signed-in
// user pass through so each route's requireAuth still answers 401; the
// token-authenticated relay and the public stats API have their own gates.
// Express matches routes case-insensitively and ignores one trailing slash,
// so the path is folded the same way here or `/API/settings/` would slip by.
// Refused writes are logged by lib/audit/middleware.js. Refused reads are
// not: the page itself asks for admin-only data in the background (backup
// health, relay tokens) and would fill the log for nothing.
function accessGuard(req, res, next) {
  const path = req.path.toLowerCase().replace(/\/+$/, '');
  if (!path.startsWith('/api/') || /^\/api\/(relay|public)\//.test(path)) return next();
  const role = roleOf(req);
  if (!role) return next();
  const needed = requiredRole(req.method, path);
  if (atLeast(role, needed)) return next();
  return res.status(403).json({ error: `Your role (${LABELS[role]}) can't do this -- it needs ${LABELS[needed]}.` });
}

module.exports = { requiredRole, accessGuard };
