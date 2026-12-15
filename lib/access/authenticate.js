// Checks a sign-in and decides the role. RADIUS off: local accounts only
// (lib/user-store.js). RADIUS on: Radish is asked first and its role wins;
// a local account is then tried only as Settings -> Authentication's
// localFallback allows (see lib/access/auth-config.js).
// -> { ok, source: 'local' | 'local-fallback' | 'radius', role?, reason, unreachable? }
const userStore = require('../user-store');
const authConfig = require('./auth-config');
const radiusAuth = require('./radius-auth');

async function checkLocal(username, password) {
  const user = userStore.find(username);
  if (!user) return { ok: false, source: 'local', reason: 'no local account' };
  if (!(await userStore.verify(username, password))) return { ok: false, source: 'local', reason: 'wrong password' };
  return { ok: true, source: 'local', role: user.role, reason: 'local password' };
}

async function authenticate(username, password, { callingStation } = {}) {
  const radius = authConfig.get().radius;
  if (!radius.enabled) return checkLocal(username, password);

  const remote = await radiusAuth.authenticate(radius, username, password, { callingStation });
  if (remote.ok) return { ok: true, source: 'radius', role: remote.role, reason: `${remote.reason} from ${remote.server}` };

  const mayFallBack = radius.localFallback === 'always' || (radius.localFallback === 'unreachable' && remote.unreachable);
  if (mayFallBack && userStore.find(username)) {
    const local = await checkLocal(username, password);
    if (local.ok) return { ...local, source: 'local-fallback', reason: `RADIUS: ${remote.reason}; local password accepted` };
  }
  return { ok: false, source: 'radius', unreachable: Boolean(remote.unreachable), reason: remote.reason };
}

module.exports = { authenticate };
