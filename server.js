const express = require('express');
const compression = require('compression');
const http = require('http');
const path = require('path');
const { insideDir } = require('./lib/safe-path');
const multer = require('multer');
const { WebSocketServer } = require('ws');

const { sessionMiddleware, requireAuth, isAuthed, login, logout } = require('./lib/auth');
const labManager = require('./lib/lab-manager');
const hostStats = require('./lib/host-stats');
const statsBuilder = require('./lib/stats');
const apiSettings = require('./lib/api-settings');
const apiTokens = require('./lib/api-tokens');
const { buildPublicRoutes } = require('./lib/public-routes');
const { buildApiRelayRoutes } = require('./lib/api-relay');
const { handleConnection: handleConsoleConnection } = require('./lib/console-bridge');
const guiProxy = require('./lib/gui-proxy');
const { handleConnection: handleRunbookConnection } = require('./lib/runbook-bridge');
const { seedBuiltins } = require('./lib/runbooks/seed');
const { attachHeartbeat } = require('./lib/ws-heartbeat');

const { buildLabsRoutes } = require('./routes/labs');
const { buildNodeOpsRoutes } = require('./routes/node-ops');
const { buildLabPowerRoutes } = require('./routes/lab-power');
const { buildCheckpointsRoutes } = require('./routes/checkpoints');
const { buildSettingsRoutes } = require('./routes/settings');
const { buildSetupWizardRoutes } = require('./routes/setup-wizard');
const { buildBridgesStoragesRoutes } = require('./routes/bridges-storages');
const { buildTemplatesRoutes } = require('./routes/templates');
const { buildVmsRoutes } = require('./routes/vms');
const { buildUsersRoutes } = require('./routes/users');
const { buildAuthSettingsRoutes } = require('./routes/auth-settings');
const { buildAboutRoutes } = require('./routes/about');
const { accessGuard } = require('./lib/access/policy');
const { tokenAuth } = require('./lib/access/token-auth');
const { buildApiV1Routes } = require('./routes/api-v1');
const { buildSyslogSettingsRoutes } = require('./routes/syslog-settings');
const { buildApiTokensRoutes } = require('./routes/api-tokens');
const { buildRunbooksRoutes } = require('./routes/runbooks');
const { buildStoreRoutes } = require('./routes/store');
const { buildPresenceRoutes } = require('./routes/presence');
const { buildReservationsRoutes } = require('./routes/reservations');
const { buildTemplateCatalogRoutes } = require('./routes/template-catalog');
const { buildAuditRoutes } = require('./routes/audit');
const { buildLabTransferRoutes } = require('./routes/lab-transfer');
const { buildBackupRoutes } = require('./routes/backup');
const { buildBackupRestoreRoutes } = require('./routes/backup-restore');
const { buildMgmtNetRoutes } = require('./routes/mgmt-net');
const { buildMgmtNetDataRoutes } = require('./routes/mgmt-net-data');
const mgmtLeases = require('./lib/mgmt-net/leases');
const backupSchedule = require('./lib/backup/schedule');
const { auditMiddleware } = require('./lib/audit/middleware');
const { sameOriginGuard, crossSiteReason } = require('./lib/same-origin');
const { watchErrors } = require('./lib/ws-message');
const shutdown = require('./lib/shutdown');
const asyncLock = require('./lib/async-lock');
const labBridge = require('./lib/lab-bridge');
const runs = require('./lib/runbooks/runs');
const templateBuilder = require('./lib/template-builder');
const backupRun = require('./lib/backup/run');
const backupRestore = require('./lib/backup/restore');

hostStats.start();
seedBuiltins();
const getStats = () => statsBuilder.buildStats({ labManager, hostStats });

const PORT = process.env.PORT || 8080;
const LABS_DIR = process.env.LABS_DIR || '/labs';

// nosemgrep: javascript.express.security.audit.express-check-csurf-middleware-usage.express-check-csurf-middleware-usage -- state-changing requests are protected by sameOriginGuard (Origin / Sec-Fetch-Site) and SameSite=Lax; API-token requests carry no cookie
const app = express();

// Off by default, because trusting X-Forwarded-* from a client that isn't
// actually behind a proxy would let anyone spoof their source IP (which
// both the login throttle and the public-stats IP allowlist read). Set
// TRUST_PROXY=1 when this really does sit behind one reverse proxy --
// that's also what lets the session cookie's `secure: 'auto'` notice the
// connection is HTTPS and mark itself Secure.
if (process.env.TRUST_PROXY) {
  app.set('trust proxy', parseInt(process.env.TRUST_PROXY, 10) || 1);
}

app.use(shutdown.countChanges);

// Mounted before express.json() below, deliberately -- an /api/relay/*
// request's body must reach lib/api-relay.js as an untouched raw stream so
// it can pipe straight through to the proxied device unmodified, instead of
// this app parsing it as JSON (or failing to, for a non-JSON body) and
// having to re-serialize it. Needs no session either (bearer-token auth,
// checked inside the router itself), so it doesn't need sessionMiddleware
// first.
app.use('/api/relay', buildApiRelayRoutes({ apiTokens, apiSettings, labManager }));

// gzip for the page's HTML/JS/CSS and the JSON APIs (the status poll, Store
// entries holding whole configs). After the relay on purpose: proxied device
// traffic goes through untouched.
app.use(compression());

// Liveness for container health checks (k8s probes, podman HEALTHCHECK):
// unauthenticated, no session, says nothing about the app's data.
app.get('/healthz', (req, res) => res.json({ ok: true }));

// 10 MB, not Express's 100 KB default: the Store holds whole device
// configurations as text entries (everything here is behind a login).
app.use(express.json({ limit: '10mb' }));
app.use(tokenAuth); // personal API tokens (Bearer lbp_...) -- before the session, see lib/access/token-auth.js
app.use(sessionMiddleware);
// Refuses changes sent by another site's page with this user's cookie -- see lib/same-origin.js.
app.use(['/api', '/login', '/logout'], sameOriginGuard);
// Records every change made through /api/* -- see lib/audit/middleware.js.
app.use(auditMiddleware);
app.use(accessGuard); // per-role limits on every /api route, see lib/access/policy.js
app.use(express.static(path.join(__dirname, 'public'), { index: false }));
// The terminal and topology libraries, served from this app's own npm
// dependencies (exact versions in package.json) instead of a CDN -- an office
// network without internet access still gets working consoles and graphs.
const vendorDir = (pkg) => insideDir(__dirname, 'node_modules', pkg);
app.use('/vendor/xterm', express.static(vendorDir('@xterm/xterm'), { index: false, maxAge: '7d' }));
app.use('/vendor/xterm-addon-fit', express.static(vendorDir('@xterm/addon-fit'), { index: false, maxAge: '7d' }));
app.use('/vendor/cytoscape', express.static(vendorDir('cytoscape/dist'), { index: false, maxAge: '7d' }));
// The UI font, served from labber itself (pinned @fontsource package): no
// call to Google Fonts on every page view, and it works with no internet.
app.use('/vendor/jetbrains-mono', express.static(vendorDir('@fontsource/jetbrains-mono'), { index: false, maxAge: '7d' }));

app.get('/login', (req, res) => {
  if (isAuthed(req)) return res.redirect('/');
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});
app.post('/login', login);
app.post('/logout', logout);

app.get('/', (req, res) => {
  if (!isAuthed(req)) return res.redirect('/login');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Route groups (routes/*.js) -- each is a thin Express Router factory over
// the same lib/*.js modules this file used to call directly. Split out so
// no single file mixes app wiring with every route's own logic; see the
// labber-pve full-review plan's file-size pass for the rationale.
app.use(buildLabsRoutes({ requireAuth, getStats }));
app.use(buildNodeOpsRoutes({ requireAuth }));
app.use(buildLabPowerRoutes({ requireAuth }));
app.use(buildCheckpointsRoutes({ requireAuth }));
app.use(buildSettingsRoutes({ requireAuth }));
app.use(buildSetupWizardRoutes({ requireAuth }));
app.use(buildBridgesStoragesRoutes({ requireAuth }));
app.use(buildTemplatesRoutes({ requireAuth, labsDir: LABS_DIR }));
app.use(buildVmsRoutes({ requireAuth }));
app.use(buildUsersRoutes({ requireAuth }));
app.use(buildAuthSettingsRoutes({ requireAuth }));
app.use(buildAboutRoutes({ requireAuth }));
app.use(buildApiV1Routes({ requireAuth }));
app.use(buildSyslogSettingsRoutes({ requireAuth }));
app.use(buildApiTokensRoutes({ requireAuth }));
app.use(buildRunbooksRoutes({ requireAuth }));
app.use(buildStoreRoutes({ requireAuth }));
app.use(buildPresenceRoutes({ requireAuth }));
app.use(buildReservationsRoutes({ requireAuth }));
app.use(buildTemplateCatalogRoutes({ requireAuth }));
app.use(buildAuditRoutes({ requireAuth }));
app.use(buildLabTransferRoutes({ requireAuth }));
app.use(buildBackupRoutes({ requireAuth }));
app.use(buildBackupRestoreRoutes({ requireAuth }));
app.use(buildMgmtNetRoutes({ requireAuth }));
app.use(buildMgmtNetDataRoutes({ requireAuth }));

// Unauthenticated, gated by its own enabled toggle -- see lib/public-routes.js.
app.use(buildPublicRoutes({ apiSettings, getStats }));

// --- Error handling ------------------------------------------------------------
// Registered last (Express convention: any 4-arg middleware after every
// route catches whatever's thrown/passed to next(err) upstream) --
// most importantly multer's own errors (aborted mid-upload, file too large,
// an ingress/proxy killing a long-running large-file request), which
// otherwise fall through to Express's default HTML error page instead of
// JSON. Every frontend handler here (fetch and the XHR upload in
// templates.js) assumes a JSON body, so without this an upstream failure
// surfaces only as an opaque "unexpected response from server" instead of
// whatever actually went wrong -- exactly what happened on a large F5
// upload that likely hit a size/timeout limit somewhere between the
// browser and this app.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  console.error('Unhandled request error:', err);
  const status = err instanceof multer.MulterError ? 400 : err.status || 500;
  res.status(status).json({ error: err.message || 'Internal server error' });
});

// --- Websockets: console bridge + lab deploy/destroy streaming -----------------
// nosemgrep: problem-based-packs.insecure-transport.js-node.using-http-server.using-http-server -- plain HTTP inside the container; TLS is terminated by the ingress / reverse proxy in front
const server = http.createServer(app);
const WS_PATHS = ['/ws/console', '/ws/lab', '/ws/runbook'];
// 2 MiB per message: far above any real browser message (a pasted config is
// the largest), far below ws's 100 MiB default an abusive client could send.
const wss = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
attachHeartbeat(wss, Number(process.env.WS_HEARTBEAT_MS) || undefined); // keep live logs/consoles open through proxy idle timeouts

// express-session needs a res-like object to hook into; the upgrade request
// never gets a real one, so a minimal stub is enough since we're only
// reading req.session here, not writing a new cookie.
const resStub = { getHeader: () => {}, setHeader: () => {}, end: () => {} };

server.on('upgrade', (req, socket, head) => {
  if (!WS_PATHS.includes(req.url)) {
    socket.destroy();
    return;
  }
  const crossSite = crossSiteReason(req);
  if (crossSite) {
    console.warn(`same-origin: refused websocket ${req.url} -- ${crossSite}`);
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    socket.destroy();
    return;
  }
  sessionMiddleware(req, resStub, () => {
    if (!isAuthed(req)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });
});

const WS_HANDLERS = {
  '/ws/lab': labBridge.handleConnection,
  '/ws/console': handleConsoleConnection,
  '/ws/runbook': handleRunbookConnection,
};

wss.on('connection', (ws, req) => {
  watchErrors(ws, req.url);
  WS_HANDLERS[req.url](ws, req);
});

// Last resort: a promise rejection nobody handled is logged instead of ending
// the process (Node's default), which would drop every console, runbook run,
// lab operation and in-memory session at once. Code paths still handle their
// own errors; this only keeps one missed path from becoming an outage.
process.on('unhandledRejection', (err) => {
  console.error(`unhandled rejection (kept running): ${err && err.stack ? err.stack : err}`);
});

// Node's own default requestTimeout (5m) was silently killing large qcow2/iso
// template uploads with a 408 -- independent of, and downstream of, every
// reverse-proxy/Ingress timeout already raised for the same reason. A
// fixed 30m replacement value was tried first, but that's a *total-duration*
// cap (unlike HAProxy's idle-based timeouts, which a continuously-if-slowly
// trickling upload never trips) -- confirmed hit for real on a slow remote
// upload that ran ~30m before failing. Any fixed cap is fundamentally at
// odds with lib/upload-throttle.js's whole point (deliberately letting an
// upload run slow, e.g. to protect a fragile node's disk, or just a slow
// remote connection) -- a bigger fixed number only moves the same failure
// further out. Disabled entirely instead; multer's own 32GB fileSize limit
// (routes/templates.js) is the real, time-independent abuse guard.
server.requestTimeout = 0; // 0 = disabled, per Node's http.Server docs

server.listen(PORT, () => {
  console.log(`labber-pve listening on port ${PORT}`);
});

guiProxy.start();
mgmtLeases.start(); // Settings -> Lab management network: lease/health poll, idle unless the gateway is deployed
backupSchedule.start(); // Settings -> Backup's monthly / weekly backups (lib/backup/schedule.js)

// SIGTERM from docker, podman, Kubernetes or systemd: finish what runs, then go.
const STOPPED = 'cut short: labber was stopped';
shutdown.onSignals({
  servers: [server, guiProxy.server],
  wss,
  work: [
    { name: 'runbook(s)', count: runs.runningCount, abort: () => runs.abortAll(STOPPED) },
    { name: 'lab operation(s)', count: labBridge.runningCount, cut: () => labBridge.recordCut(STOPPED) },
    { name: 'template build(s)', count: templateBuilder.runningJobs },
    { name: 'backup or restore', count: () => Number(backupRun.isRunning() || backupRestore.isRunning()) },
    { name: 'step(s) on Proxmox', count: asyncLock.activeCount },
  ],
});
