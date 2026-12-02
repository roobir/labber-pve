// Setup-wizard verify mode: checks an existing setup and reports what is in
// place, what has drifted and what is missing, without changing anything.
// It reads Proxmox with the wizard's admin session (discover.js, GETs only),
// signs in the way labber does with its saved token and console account
// (verify-live.js), and compares both with labber's saved connection
// (verify-report.js). Nothing is written to Proxmox or to labber's settings;
// to fix what the report shows, review the wizard's plan and apply it.

const configStore = require('../config-store');
const { parseHost } = require('./tls-probe');
const { discover } = require('./discover');
const { liveChecks } = require('./verify-live');
const { buildReport } = require('./verify-report');
const { expectedSetup } = require('./verify-expected');
const { configuredTemplates, templateStoragePaths } = require('./verify-templates');

function sameHost(config, sessionHost) {
  try { return parseHost(config.host).origin === sessionHost; } catch (err) { return false; }
}

// wizardSession: the active session from session.js ({ client, info }).
async function verifySetup(wizardSession) {
  const config = configStore.get();
  const configured = configStore.isConfigured();
  const sessionHost = wizardSession.info.host;
  const compare = configured && sameHost(config, sessionHost);
  if (!compare) return buildReport({ env: null, config, live: null, sessionHost, configured });
  const env = await discover(wizardSession.client, { node: config.node });
  // Every path labber needs: the wizard's grants plus its templates' storages.
  const paths = [...new Set([...expectedSetup(env, config).acls.map((a) => a.path), ...templateStoragePaths(configuredTemplates(env, config))])];
  const live = await liveChecks(config, paths);
  return buildReport({ env, config, live, sessionHost, configured });
}

module.exports = { verifySetup };
