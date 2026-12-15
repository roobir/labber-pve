// Settings -> Authentication (admin only, see lib/access/policy.js): the
// RADIUS server, role values and local fallback (lib/access/auth-config.js),
// plus a test sign-in that shows what Radish answered without starting a
// session. The test uses the form as typed, so settings can be checked
// before they are saved.
const express = require('express');
const authConfig = require('../lib/access/auth-config');
const radiusAuth = require('../lib/access/radius-auth');
const audit = require('../lib/audit/log');
const { clientIp } = require('../lib/client-ip');

function buildAuthSettingsRoutes({ requireAuth }) {
  const router = express.Router();

  router.get('/api/auth-settings', requireAuth, (req, res) => {
    res.json(authConfig.getSafe());
  });

  router.put('/api/auth-settings', requireAuth, (req, res) => {
    try {
      res.json(authConfig.save(req.body));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/api/auth-settings/test', requireAuth, async (req, res) => {
    const { username, password } = req.body || {};
    if (!username || !password) return res.status(400).json({ error: 'Enter a username and password to test with' });
    let settings;
    try {
      settings = { ...authConfig.resolve(req.body), enabled: true };
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    const result = await radiusAuth.authenticate(settings, String(username), String(password));
    // Recorded here rather than by the audit middleware, so the outcome is
    // the sign-in's (not the HTTP status) and the password never comes near it.
    audit.record({ user: req.session.username, ip: clientIp(req), action: 'auth.test', target: String(username).slice(0, 64), result: result.ok ? 'ok' : 'failed', detail: { role: result.role, reason: result.reason } });
    res.json(result);
  });

  return router;
}

module.exports = { buildAuthSettingsRoutes };
