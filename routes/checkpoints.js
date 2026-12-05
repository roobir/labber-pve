// Read-only side of lab checkpoints, for the Checkpoints window
// (public/js/checkpoints*.js):
//   GET /api/checkpoints                         every lab's checkpoints + other snapshots
//   GET /api/checkpoints/:lab/preflight?name=&mode=[&storage=&vzMode=]  what a new checkpoint would do
//   GET /api/checkpoints/:lab/:name/rollback-preflight
//   GET /api/checkpoints/:lab/history             past operations with their output
// Taking, retrying, rolling back and deleting run as lab operations over
// /ws/lab (lib/lab-bridge.js), so they stream their output and are audited.
const express = require('express');
const { inventory } = require('../lib/checkpoints/inventory');
const { checkpointPreflight } = require('../lib/checkpoints/preflight');
const { rollbackPreflight } = require('../lib/checkpoints/rollback');
const history = require('../lib/checkpoints/history');
const { runningAction } = require('../lib/lab-bridge');
const { listLabs } = require('../lib/lab-files');

function buildCheckpointsRoutes({ requireAuth }) {
  const router = express.Router();

  const knownLab = (req, res, next) => {
    if (listLabs().includes(req.params.lab)) return next();
    return res.status(404).json({ error: `no lab called "${req.params.lab}"` });
  };

  router.get('/api/checkpoints', requireAuth, async (req, res) => {
    try {
      res.json(await inventory(runningAction));
    } catch (err) {
      res.status(502).json({ error: `could not list snapshots from Proxmox: ${err.message}` });
    }
  });

  router.get('/api/checkpoints/:lab/preflight', requireAuth, knownLab, async (req, res) => {
    try {
      const q = req.query;
      res.json(await checkpointPreflight(req.params.lab, {
        name: String(q.name || ''), mode: String(q.mode || ''), storage: q.storage ? String(q.storage) : undefined, vzMode: String(q.vzMode || 'snapshot'),
      }));
    } catch (err) {
      res.status(502).json({ error: `checkpoint check failed: ${err.message}` });
    }
  });

  // Also for a lab whose file is gone: its history may still be worth reading.
  router.get('/api/checkpoints/:lab/history', requireAuth, (req, res) => {
    try {
      res.json(history.list(req.params.lab));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/api/checkpoints/:lab/:name/rollback-preflight', requireAuth, knownLab, async (req, res) => {
    try {
      res.json(await rollbackPreflight(req.params.lab, req.params.name));
    } catch (err) {
      res.status(502).json({ error: `rollback check failed: ${err.message}` });
    }
  });

  return router;
}

module.exports = { buildCheckpointsRoutes };
