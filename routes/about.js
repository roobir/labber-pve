// Settings -> About's "This server" box: the running version (package.json),
// the git commit CI built the image from (LABBER_COMMIT, a build arg set in
// .github/workflows/build-and-publish.yml; empty for local runs) and when
// this process started. Readable by every signed-in role.
const express = require('express');
const { version } = require('../package.json');

const startedAt = new Date().toISOString();

function buildAboutRoutes({ requireAuth }) {
  const router = express.Router();
  router.get('/api/about', requireAuth, (req, res) => {
    res.json({ version, commit: (process.env.LABBER_COMMIT || '').slice(0, 12), startedAt });
  });
  return router;
}

module.exports = { buildAboutRoutes };
