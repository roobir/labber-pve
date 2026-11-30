// REST API for the lab management network's data: reservations (with each
// node's outside access addresses on the gateway), live DHCP leases, lease
// release, and moving a deployed lab's link onto the managed network.
const express = require('express');
const mgmtSettings = require('../lib/mgmt-net/settings');
const reservations = require('../lib/mgmt-net/reservations');
const gatewaySync = require('../lib/mgmt-net/gateway-sync');
const leases = require('../lib/mgmt-net/leases');
const migrate = require('../lib/mgmt-net/migrate');
const migrateOut = require('../lib/mgmt-net/migrate-out');
const pve = require('../lib/proxmox-client');
const labManager = require('../lib/lab-manager');
const views = require('../lib/mgmt-net/view-rows');

const fail = (res, err) => res.status(err.status || 500).json({ error: err.message });

// "lab/node" -> VM status, for every deployed node: one Proxmox call. If
// Proxmox can't be asked, states fall back to 'unknown' rather than failing.
async function vmStates() {
  const states = new Map();
  let byVmid = new Map();
  try {
    byVmid = new Map((await pve.listVms()).map((v) => [Number(v.vmid), v.status]));
  } catch (err) {
    console.error(`mgmt-net: cannot read VM states from Proxmox (${err.message})`);
  }
  for (const labFile of labManager.listLabs()) {
    const state = labManager.readState(labFile);
    for (const [node, n] of Object.entries((state && state.nodes) || {})) {
      states.set(`${labFile.replace(/\.lab\.yml$/, '')}/${node}`, byVmid.get(Number(n.vmid)) || 'unknown');
    }
  }
  return states;
}

function buildMgmtNetDataRoutes({ requireAuth }) {
  const router = express.Router();

  router.get('/api/mgmt-net/reservations', requireAuth, async (req, res) => {
    try {
      res.json({ reservations: views.reservationRows(reservations.list(), leases.getStatus().leases, await vmStates(), mgmtSettings.get()), gatewayIp: mgmtSettings.get().upstream.ip });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/mgmt-net/reservations', requireAuth, async (req, res) => {
    try {
      const entry = reservations.addManual(req.body || {}, mgmtSettings.get());
      const sync = mgmtSettings.readiness().ready ? await gatewaySync.sync(`reservation ${entry.key} added`) : null;
      res.json({ entry, sync });
    } catch (err) {
      fail(res, Object.assign(err, { status: err.status || 400 }));
    }
  });

  router.delete(/^\/api\/mgmt-net\/reservations\/(.+)$/, requireAuth, async (req, res) => {
    try {
      const key = decodeURIComponent(req.params[0]);
      reservations.remove(key);
      const sync = mgmtSettings.readiness().ready ? await gatewaySync.sync(`reservation ${key} removed`) : null;
      res.json({ ok: true, sync });
    } catch (err) {
      fail(res, err);
    }
  });

  // Fresh read from the gateway (not the last poll), for the Leases tab.
  router.get('/api/mgmt-net/leases', requireAuth, async (req, res) => {
    try {
      const status = await leases.pollOnce();
      res.json({ leases: views.leaseRows(status.leases, reservations.list(), await vmStates()), lastOkAt: status.lastOkAt, lastError: status.lastError });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/mgmt-net/leases/release', requireAuth, async (req, res) => {
    try {
      const mac = String(req.body?.mac || '').toLowerCase();
      const owner = reservations.list().find((r) => r.mac === mac && r.active);
      if (owner) return res.status(409).json({ error: `${mac} is reserved for ${owner.key} -- the gateway would hand ${owner.ip} straight back, so releasing does nothing` });
      await gatewaySync.releaseLease(mac);
      res.json({ ok: true });
    } catch (err) {
      fail(res, err);
    }
  });

  // dryRun (default true) returns the plan; dryRun: false starts the job.
  // direction: "onto" the managed network (default) or "off" it, back to an
  // external `bridge`.
  router.post('/api/labs/:name/mgmt-migrate', requireAuth, async (req, res) => {
    const { link, mode = 'restart', dryRun = true, direction = 'onto', bridge } = req.body || {};
    const lab = req.params.name;
    try {
      if (direction === 'off') {
        if (dryRun !== false) return res.json({ plan: await migrateOut.plan(lab, link, mode, bridge) });
        return res.json({ job: migrateOut.apply(lab, link, mode, bridge, req.session.username) });
      }
      if (dryRun !== false) return res.json({ plan: await migrate.plan(lab, link, mode) });
      res.json({ job: migrate.apply(lab, link, mode, req.session.username) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/api/mgmt-net/migrate', requireAuth, (req, res) => {
    res.json({ job: migrate.currentJob() });
  });

  return router;
}

module.exports = { buildMgmtNetDataRoutes };
