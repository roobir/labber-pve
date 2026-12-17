const session = require('express-session');
const userStore = require('./user-store');
const { authenticate } = require('./access/authenticate');
const { roleOf } = require('./access/session-role');
const { clientIp } = require('./client-ip');
const audit = require('./audit/log');

// Multi-user (see lib/user-store.js) -- the session remembers *which* user
// and where the sign-in came from (local account or RADIUS, see
// lib/access/authenticate.js). requireAuth/isAuthed answer "is someone signed
// in who still has a role" (lib/access/session-role.js), so removing a local
// account ends its sessions; what each role may do is lib/access/policy.js.
const SESSION_SECRET = process.env.SESSION_SECRET;

if (!SESSION_SECRET) {
  throw new Error('SESSION_SECRET env var is required (random string for signing session cookies)');
}

// nosemgrep: javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-domain, javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-expires, javascript.express.security.audit.express-cookie-settings.express-cookie-session-no-secure -- host-only on purpose (no Domain); maxAge sets the expiry; secure:auto marks it Secure on HTTPS (TRUST_PROXY behind a proxy)
const sessionMiddleware = session({
  // Own cookie name (not express-session's default "connect.sid", which tells a
  // scanner or attacker what runs here). Host-only on purpose: no Domain, so the
  // cookie never reaches other hosts under the same domain (e.g. the web rp one).
  name: 'labber.sid',
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    path: '/',
    sameSite: 'lax',
    maxAge: 12 * 60 * 60 * 1000,
    // 'auto' marks the cookie Secure only on a connection Express
    // considers HTTPS. Behind a TLS-terminating proxy that's only true
    // once TRUST_PROXY is set (see server.js), which is exactly the
    // deployment where the cookie should be Secure -- and on plain-HTTP
    // local dev it stays unset, so nothing breaks there.
    secure: 'auto',
  },
});

function requireAuth(req, res, next) {
  if (roleOf(req)) return next();
  return res.status(401).json({ error: 'not authenticated' });
}

// Same check, usable outside express middleware (e.g. the ws upgrade
// handler, which has the raw request/session but no res.json()).
function isAuthed(req) {
  return Boolean(roleOf(req));
}

// --- Login throttling ---------------------------------------------------
// The dashboard fronts real Proxmox credentials and lab appliance GUIs, so
// an unlimited-guess login form is worth closing off. Deliberately
// in-memory rather than another JSON file on the shared volume: this is a
// speed bump against online guessing, and losing the counters on restart
// is an acceptable (and self-limiting) trade for not writing to disk on
// every failed attempt.
const MAX_ATTEMPTS = parseInt(process.env.LOGIN_MAX_ATTEMPTS, 10) || 10;
const LOCKOUT_MS = (parseInt(process.env.LOGIN_LOCKOUT_MINUTES, 10) || 10) * 60 * 1000;
const attempts = new Map(); // ip -> { count, firstAt }

function isLockedOut(ip) {
  const record = attempts.get(ip);
  if (!record) return false;
  if (Date.now() - record.firstAt > LOCKOUT_MS) {
    attempts.delete(ip);
    return false;
  }
  return record.count >= MAX_ATTEMPTS;
}

function recordFailure(ip) {
  const record = attempts.get(ip);
  if (!record || Date.now() - record.firstAt > LOCKOUT_MS) {
    attempts.set(ip, { count: 1, firstAt: Date.now() });
    return;
  }
  record.count += 1;
}

async function login(req, res) {
  const { username, password } = req.body || {};
  const ip = clientIp(req);

  if (isLockedOut(ip)) {
    return res.status(429).json({ error: 'too many failed attempts -- try again later' });
  }

  const result = typeof username === 'string' && typeof password === 'string' && username && password
    ? await authenticate(username, password, { callingStation: ip })
    : { ok: false, reason: 'missing username or password' };
  if (!result.ok) {
    recordFailure(ip);
    // Failed attempts are bounded per IP by the lockout above, so they
    // cannot flood the audit log; attempts made while locked out are not
    // recorded one by one -- the lockout itself is, once. The typed name is
    // kept only if it is a real account: a password typed into the username
    // box by mistake must not end up in the log.
    const who = typeof username === 'string' && userStore.find(username) ? username : '(unknown user)';
    audit.record({ user: who, ip, action: 'auth.login', result: 'failed', detail: { source: result.source, reason: result.reason } });
    if (isLockedOut(ip)) audit.record({ user: who, ip, action: 'auth.lockout', result: 'denied', detail: { minutes: LOCKOUT_MS / 60000 } });
    if (result.unreachable) return res.status(503).json({ error: 'the sign-in server did not answer -- try again, or ask an admin' });
    return res.status(401).json({ error: 'invalid credentials' });
  }

  attempts.delete(ip);

  // Regenerate before storing the username: without this, whatever
  // session id the browser arrived with becomes an authenticated one.
  // Anyone who could plant a known session cookie beforehand (shared
  // machine, an XSS elsewhere on the domain) would then be riding the
  // session the moment the real user logs in.
  req.session.regenerate((err) => {
    if (err) return res.status(500).json({ error: 'could not start session' });
    req.session.username = username;
    req.session.authSource = result.source === 'radius' ? 'radius' : 'local';
    req.session.radiusFallback = result.source === 'local-fallback'; // RADIUS did not let them in; the local password did
    req.session.role = result.role;
    audit.record({ user: username, ip, action: 'auth.login', detail: { source: result.source, role: result.role } });
    res.json({ ok: true });
  });
}

function logout(req, res) {
  const user = req.session && req.session.username;
  if (user) audit.record({ user, ip: clientIp(req), action: 'auth.logout' });
  req.session.destroy(() => res.json({ ok: true }));
}

module.exports = { sessionMiddleware, requireAuth, isAuthed, login, logout };
