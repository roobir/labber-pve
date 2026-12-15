// The role behind a request's session. Local accounts are looked up on every
// call, so a role change or a removed account takes effect on the next
// request. RADIUS users keep the role Radish returned at sign-in for the life
// of the session (12 hours at most, see lib/auth.js), or until an admin turns
// RADIUS off, which ends every RADIUS session at once.
const userStore = require('../user-store');
const authConfig = require('./auth-config');
const { isRole, atLeast } = require('./roles');

function roleOf(req) {
  const session = req && req.session;
  if (!session || !session.username) return null;
  if (session.authSource === 'token') return isRole(session.role) ? session.role : null; // checked per request by token-auth.js
  if (session.authSource === 'radius') return authConfig.get().radius.enabled && isRole(session.role) ? session.role : null;
  const user = userStore.find(session.username);
  return user ? user.role : null;
}

// For the websocket bridges, which have the session but no express route to
// run lib/access/policy.js on: starting lab operations and aborting runs.
const canOperate = (req) => atLeast(roleOf(req), 'operator');

module.exports = { roleOf, canOperate };
