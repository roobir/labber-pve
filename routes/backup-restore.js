// Settings -> Backup -> Restore (lib/backup/restore.js).
//
//   GET  /api/backup/restore/commits  the backups in the repository folder
//   POST /api/backup/restore/plan     dry run: { commit, overwrite } -> plan
//   POST /api/backup/restore          restore: { commit, overwrite } -> job
//   GET  /api/backup/restore/job      the running / last restore job
const express = require('express');
const restore = require('../lib/backup/restore');
const { clientIp } = require('../lib/client-ip');

function buildBackupRestoreRoutes({ requireAuth }) {
  const router = express.Router();
  const fail = (res, err) => res.status(err.status && err.status < 500 ? err.status : 400).json({ error: err.message });

  router.get('/api/backup/restore/commits', requireAuth, async (req, res) => {
    try {
      res.json(await restore.commits());
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/backup/restore/plan', requireAuth, async (req, res) => {
    try {
      res.json(await restore.dryRun(req.body || {}));
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/backup/restore', requireAuth, (req, res) => {
    const { commit, overwrite } = req.body || {};
    try {
      res.json({ job: restore.start({ commit, overwrite: overwrite === true, user: req.session.username, ip: clientIp(req) }) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/api/backup/restore/job', requireAuth, (req, res) => res.json({ job: restore.currentJob() }));

  return router;
}

module.exports = { buildBackupRestoreRoutes };
