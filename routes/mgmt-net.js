// REST API for Settings -> Lab management network: settings, the gateway's
// lifecycle (deploy / destroy / test / sync), status and the event feed.
// Reservations, leases, access addresses and lab migration live in
// routes/mgmt-net-data.js. Every change call is audited (lib/audit/actions.js).
const express = require('express');
const mgmtSettings = require('../lib/mgmt-net/settings');
const schema = require('../lib/mgmt-net/settings-schema');
const keys = require('../lib/mgmt-net/keys');
const gatewayDeploy = require('../lib/mgmt-net/gateway-deploy');
const gatewaySync = require('../lib/mgmt-net/gateway-sync');
const gatewayTest = require('../lib/mgmt-net/gateway-test');
const gatewayDiagnose = require('../lib/mgmt-net/gateway-diagnose');
const leases = require('../lib/mgmt-net/leases');
const events = require('../lib/mgmt-net/events');

const fail = (res, err) => res.status(err.status || 500).json({ error: err.message, ...(err.errors ? { errors: err.errors } : {}) });

// Never sent to the browser: the gateway's root password and the private key.
function gatewayView() {
  const record = mgmtSettings.getGateway();
  if (!record) return null;
  const { vmid, phase, deployedAt, deployedBy, readyAt, hostKey } = record;
  return { vmid, phase, deployedAt, deployedBy, readyAt, hostKey: hostKey || null };
}

function overview() {
  const settings = mgmtSettings.get();
  const { leases: list, ...health } = leases.getStatus();
  return {
    settings,
    problems: settings.enabled ? schema.validate(settings) : [],
    gateway: gatewayView(),
    readiness: mgmtSettings.readiness(),
    health: { ...health, leaseCount: list.length },
    job: gatewayDeploy.currentJob(),
    publicKey: keys.loadOrCreate().publicKey,
  };
}

function buildMgmtNetRoutes({ requireAuth }) {
  const router = express.Router();

  router.get('/api/mgmt-net', requireAuth, (req, res) => {
    try {
      res.json(overview());
    } catch (err) {
      fail(res, err);
    }
  });

  router.put('/api/mgmt-net/settings', requireAuth, async (req, res) => {
    try {
      const { lanChanged, firewallChanged } = mgmtSettings.save(req.body || {});
      const pushed = [];
      const reason = `settings saved by ${req.session.username}`;
      if (mgmtSettings.readiness().ready && lanChanged) {
        await gatewaySync.applyLan(reason);
        pushed.push('LAN/DHCP range and DNS');
      }
      if (mgmtSettings.readiness().ready && firewallChanged) {
        await gatewaySync.sync(reason);
        pushed.push('port forwards and outbound NAT');
      }
      res.json({ ...overview(), lan: pushed.length ? `${pushed.join(' + ')} pushed to the gateway` : null });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/mgmt-net/gateway/deploy', requireAuth, (req, res) => {
    try {
      res.json({ job: gatewayDeploy.deploy(req.session.username) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/mgmt-net/gateway/destroy', requireAuth, (req, res) => {
    try {
      res.json({ job: gatewayDeploy.destroy(req.session.username, { force: req.body?.force === true }) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/mgmt-net/gateway/test', requireAuth, async (req, res) => {
    try {
      const { target } = gatewaySync.requireReady();
      const result = await gatewayTest.run(target);
      events.record('gateway.test', `self-test ${result.ok ? 'passed' : 'FAILED'} (${req.session.username})`, { level: result.ok ? 'info' : 'error', detail: { failed: result.checks.filter((c) => !c.ok).map((c) => c.name) } });
      res.json(result);
    } catch (err) {
      fail(res, err);
    }
  });

  // Read-only: fixed view commands on the gateway (lib/mgmt-net/gateway-diagnose.js).
  router.get('/api/mgmt-net/gateway/diagnose', requireAuth, async (req, res) => {
    try {
      const { target } = gatewaySync.requireReady();
      res.json({ sections: await gatewayDiagnose.run(target) });
    } catch (err) {
      fail(res, err);
    }
  });

  router.post('/api/mgmt-net/sync', requireAuth, async (req, res) => {
    try {
      res.json(await gatewaySync.sync(`sync now by ${req.session.username}`));
    } catch (err) {
      fail(res, err);
    }
  });

  router.get('/api/mgmt-net/events', requireAuth, (req, res) => {
    res.json({ events: events.list({ sinceId: Number(req.query.since) || 0, limit: Math.min(Number(req.query.limit) || 200, 1000) }) });
  });

  return router;
}

module.exports = { buildMgmtNetRoutes };
