const { withLock, isLocked } = require('../async-lock');
const { createCheckpoint, retryCheckpoint } = require('./create');
const { rollbackCheckpoint } = require('./rollback');
const { deleteCheckpoints } = require('./remove');
const history = require('./history');
const store = require('./store');
const { listLabs } = require('../lab-files');

// The checkpoint operations as lab operations, for lib/lab-bridge.js: they
// stream their output, are audited and are one-at-a-time per lab like
// deploy/update/destroy. They also take the same per-lab lock as those
// (`lab:<file>`, lib/lab-deploy.js), so a checkpoint never interleaves with
// an update or destroy started some other way. Every run's output is also
// kept on disk (history.js) for the Checkpoints window's history.
const CHECKPOINT_ACTIONS = {
  checkpoint: (lab, opts, onProgress) => createCheckpoint(lab, opts, onProgress),
  'checkpoint-retry': (lab, opts, onProgress) => retryCheckpoint(lab, opts, onProgress),
  'checkpoint-rollback': (lab, opts, onProgress) => rollbackCheckpoint(lab, opts, onProgress),
  'checkpoint-delete': (lab, opts, onProgress) => deleteCheckpoints(lab, opts, onProgress),
};

function runCheckpointAction(action, lab, options, user, onProgress) {
  const fn = CHECKPOINT_ACTIONS[action];
  if (!fn) throw new Error(`Unknown checkpoint action: ${action}`);
  // A lab file, or a lab whose file is gone but still has checkpoints to clean up.
  if (!listLabs().includes(lab) && !store.labsWithRecords().includes(lab)) throw new Error(`no lab called "${lab}"`);
  const key = `lab:${lab}`;
  if (isLocked(key)) onProgress(`waiting for another operation on "${lab}" to finish...`);
  const opts = { ...(options || {}), user };
  const name = opts.name || (Array.isArray(opts.names) ? opts.names.join(', ') : '');
  return withLock(key, () => history.recorded(lab, { action, name, user }, onProgress, (capture) => fn(lab, opts, capture)));
}

// Only the fields worth keeping in the audit log.
function auditDetail(options) {
  if (!options) return undefined;
  return { name: options.name, mode: options.mode, storage: options.storage, vzMode: options.vzMode, names: Array.isArray(options.names) ? options.names.join(',') : undefined };
}

module.exports = { CHECKPOINT_ACTIONS, runCheckpointAction, auditDetail };
