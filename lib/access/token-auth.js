// Accepts a personal API token (lib/access/personal-tokens.js) as
// `Authorization: Bearer lbp_...` on /api routes. Mounted before the session
// middleware: a token request gets a plain request-only session object, which
// express-session then leaves alone, so no cookie or stored session is ever
// created for it. Everything after (role policy, audit, routes) sees the token's
// user exactly like a signed-in one. The relay (/api/relay) is mounted earlier
// and never reaches here, so a device's own Authorization header is untouched.
const personalTokens = require('./personal-tokens');
const authConfig = require('./auth-config');
const userStore = require('../user-store');

function tokenAuth(req, res, next) {
  const header = String(req.headers.authorization || '');
  if (!/^Bearer lbp_/i.test(header) || !req.path.toLowerCase().startsWith('/api/')) return next();
  const record = personalTokens.verify(header.slice(7).trim());
  if (!record) return res.status(401).json({ error: 'invalid, revoked or expired API token' });
  let role;
  if (record.source === 'radius') {
    if (!authConfig.get().radius.enabled) return res.status(401).json({ error: 'RADIUS sign-in is off, so RADIUS users\' tokens are not accepted' });
    role = record.role;
  } else {
    const user = userStore.find(record.username);
    if (!user) return res.status(401).json({ error: 'the account this token belongs to no longer exists' });
    role = user.role;
  }
  req.session = { username: record.username, authSource: 'token', role, tokenId: record.id, tokenLabel: record.label };
  return next();
}

module.exports = { tokenAuth };
