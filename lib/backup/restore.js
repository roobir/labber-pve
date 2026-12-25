// Restore from the backup repository (Settings -> Backup -> Restore):
//   commits()  the backups (commits) that touched this labber's folder
//   dryRun()   what restoring one of them would do (lib/backup/restore-plan.js)
//   start()    does it, as a background job with a live log; recorded in the
//              activity log as backup.restore
// Default is additive: nothing here is replaced unless "overwrite" is ticked,
// and even then the replaced copies are saved first (restore-apply.js). Reads
// the same repository, branch and folder the backups are written to.
const crypto = require('crypto');
const settings = require('./settings');
const backup = require('./run');
const { listBackups, readBackup } = require('./read-backup');
const restorePlan = require('./restore-plan');
const restoreApply = require('./restore-apply');
const configStore = require('../config-store');
const audit = require('../audit/log');

let job = null;

async function source() {
  const s = settings.load();
  if (!s.repoUrl || !s.token) throw Object.assign(new Error('set up the backup repository and token first (Settings -> Backup)'), { status: 400 });
  return { s, client: await backup.connect(s) };
}

async function commits() {
  const { s, client } = await source();
  return { repo: s.repoUrl, branch: s.branch, folder: s.folder, backups: await listBackups(client, { branch: s.branch, folder: s.folder }) };
}

async function load(commit, overwrite) {
  if (!/^[0-9a-f]{7,64}$/i.test(String(commit || ''))) throw Object.assign(new Error('pick a backup (commit) to restore'), { status: 400 });
  const { s, client } = await source();
  const files = await readBackup(client, { sha: commit, folder: s.folder });
  const proxmoxConfigured = !!configStore.get().host;
  return { s, files, planned: restorePlan.plan(files, { overwrite: !!overwrite, proxmoxConfigured }) };
}

async function dryRun({ commit, overwrite }) {
  const { planned } = await load(commit, overwrite);
  return planned;
}

function start({ commit, overwrite, user, ip }) {
  if (job && job.status === 'running') throw Object.assign(new Error('a restore is already running'), { status: 409 });
  if (backup.isRunning()) throw Object.assign(new Error('a backup is running -- restore when it has finished'), { status: 409 });
  job = { id: crypto.randomUUID(), commit, overwrite: !!overwrite, user, status: 'running', log: [], results: [], startedAt: new Date().toISOString() };
  const current = job;
  const progress = (line) => current.log.push(line);
  (async () => {
    progress(`reading backup ${String(commit).slice(0, 8)}${overwrite ? ' (overwrite on)' : ''}...`);
    const { s, files, planned } = await load(commit, overwrite);
    progress(`${Object.keys(files).length} files in the backup: ${Object.entries(planned.summary).map(([k, v]) => `${v} ${k}`).join(', ')}`);
    const { results, savedDir } = await restoreApply.apply({ items: planned.items, files }, progress);
    current.results = results;
    const count = (o) => results.filter((r) => r.outcome === o).length;
    if (results.some((r) => r.outcome === 'done' && r.message.includes('replaced'))) progress(`replaced files were saved first under ${savedDir}`);
    current.summary = { done: count('done'), manual: count('manual'), failed: count('failed'), skipped: count('skipped') };
    audit.record({ user, ip, action: 'backup.restore', target: `${s.repoUrl} ${s.branch}/${s.folder}@${String(commit).slice(0, 12)}`, result: count('failed') ? 'failed' : 'ok', detail: { overwrite: !!overwrite, ...current.summary } });
    return count('failed');
  })()
    .then((failed) => { current.status = failed ? 'failed' : 'ok'; progress(failed ? `restore finished with ${failed} failure(s)` : 'restore finished'); })
    .catch((err) => { current.status = 'failed'; current.error = err.message; progress(`restore FAILED: ${err.message}`); })
    .finally(() => { current.endedAt = new Date().toISOString(); });
  return current;
}

const isRunning = () => !!job && job.status === 'running';

module.exports = { commits, dryRun, start, isRunning, currentJob: () => job };
