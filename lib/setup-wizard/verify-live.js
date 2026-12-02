// Setup-wizard verify mode, the live half: signs in the way labber itself
// does, with the saved API token and console account, over the same TLS rules
// (lib/proxmox-tls.js, so a pinned fingerprint is checked too). Read only:
// GETs with the token and one console login, which only issues a ticket that
// nothing keeps. No secret is returned, only whether it worked and why not.
//
// The token's permissions are asked for per path (`?path=`), so Proxmox
// answers with what really applies there, inherited grants included: a setup
// made by hand (say one role on /) is judged by what the token can do, not by
// whether it has the exact grants the wizard would create.

const { proxmoxDispatcher } = require('../proxmox-tls');
const { call } = require('./admin-client');

async function tokenCheck(config, dispatcher, paths) {
  const headers = { Authorization: `PVEAPIToken=${config.tokenId}=${config.tokenSecret}` };
  const effective = async (path) => {
    const answer = (await call(dispatcher, config.host, headers, 'GET', '/access/permissions', { path })).data || {};
    return [path, answer[path] || {}];
  };
  try {
    await call(dispatcher, config.host, headers, 'GET', '/version');
    const perms = Object.fromEntries(await Promise.all(paths.map(effective)));
    return { ok: true, perms };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function consoleCheck(config, dispatcher) {
  if (!config.pveUsername || !config.pvePassword) return { skipped: true };
  try {
    const json = await call(dispatcher, config.host, {}, 'POST', '/access/ticket', { username: config.pveUsername, password: config.pvePassword });
    if (json.data && json.data.NeedTFA) return { ok: false, error: `${config.pveUsername} asks for a second factor, so labber can't open consoles with it` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

// config: labber's saved connection (config-store get()); paths: the
// Proxmox paths labber needs permissions on (verify.js).
async function liveChecks(config, paths) {
  const dispatcher = proxmoxDispatcher({ verifyTls: config.verifyTls, fingerprint: config.tlsFingerprint });
  try {
    const [token, consoleLogin] = await Promise.all([tokenCheck(config, dispatcher, paths), consoleCheck(config, dispatcher)]);
    return { token, console: consoleLogin };
  } finally {
    dispatcher.close().catch(() => {});
  }
}

module.exports = { liveChecks };
