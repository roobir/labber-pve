// Settings > Activity > Forward to syslog (admin only, lib/access/policy.js):
// where the activity log is sent (lib/audit/syslog.js), and a test entry.
const express = require('express');
const syslog = require('../lib/audit/syslog');
const audit = require('../lib/audit/log');
const { clientIp } = require('../lib/client-ip');

function buildSyslogSettingsRoutes({ requireAuth }) {
  const router = express.Router();
  router.get('/api/syslog-settings', requireAuth, (req, res) => res.json(syslog.view()));
  router.put('/api/syslog-settings', requireAuth, (req, res) => {
    try { res.json(syslog.save(req.body)); } catch (err) { res.status(400).json({ error: err.message }); }
  });
  // Records a real activity entry, which the forwarder sends like any other.
  router.post('/api/syslog-settings/test', requireAuth, (req, res) => {
    audit.record({ user: req.session.username, ip: clientIp(req), action: 'syslog.test', result: 'ok' });
    res.json(syslog.view());
  });
  return router;
}

module.exports = { buildSyslogSettingsRoutes };
