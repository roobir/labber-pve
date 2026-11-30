// Whole-lab power for the dashboard's lab bar (public/js/lab-actions.js):
//   POST /api/labs/:name/power { action: start | stop }
// Answers at once (202) with the nodes it will act on, then powers them in
// the background -- a graceful shutdown of several appliances takes minutes;
// the dashboard's poll shows them change. Audited as lab.power.
const express = require('express');
const labManager = require('../lib/lab-manager');
const proxmox = require('../lib/proxmox-client');

function buildLabPowerRoutes({ requireAuth }) {
  const router = express.Router();

  router.post('/api/labs/:name/power', requireAuth, async (req, res) => {
    const action = req.body?.action;
    if (action !== 'start' && action !== 'stop') return res.status(400).json({ error: 'action must be "start" or "stop"' });
    const state = labManager.listLabs().includes(req.params.name) ? labManager.readState(req.params.name) : null;
    if (!state) return res.status(400).json({ error: `"${req.params.name}" is not deployed` });
    const targets = [];
    for (const [node, n] of Object.entries(state.nodes || {})) {
      const { status } = await proxmox.getVmStatus(n.vmid).catch(() => ({ status: 'unknown' }));
      if ((action === 'start' && status === 'stopped') || (action === 'stop' && status === 'running')) targets.push({ node, vmid: n.vmid });
    }
    res.status(202).json({ ok: true, action, nodes: targets.map((t) => t.node) });
    await Promise.allSettled(targets.map(async ({ node, vmid }) => {
      try {
        if (action === 'start') await proxmox.startVm(vmid);
        else await proxmox.stopVm(vmid, { graceful: true });
      } catch (err) {
        console.error(`lab power ${action} ${req.params.name}/${node} (vmid ${vmid}) failed: ${err.message}`);
      } finally {
        labManager.invalidateVmStatuses();
      }
    }));
  });

  return router;
}

module.exports = { buildLabPowerRoutes };
