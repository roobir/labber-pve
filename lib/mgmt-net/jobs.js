// Background jobs for the lab management network (gateway deploy/destroy,
// lab migrations): one per kind at a time, each line of progress kept on the
// job for the Settings panel and also written to the event feed, so what
// happened stays visible after the job is gone.
const crypto = require('crypto');
const { withLock } = require('../async-lock');
const events = require('./events');

const jobs = new Map(); // kind -> latest job

// work(progress) does the job; progress(line, level) reports a step.
function start(kind, { action, user, lock }, work) {
  const previous = jobs.get(kind);
  if (previous && previous.status === 'running') {
    throw Object.assign(new Error(`a ${previous.action} is already running`), { status: 409 });
  }
  const job = { id: crypto.randomUUID(), kind, action, user, status: 'running', log: [], error: null, result: null, startedAt: new Date().toISOString() };
  jobs.set(kind, job);
  const progress = (line, level) => {
    job.log.push(line);
    events.record(`${kind}.step`, line, { level });
  };
  withLock(lock || `mgmt-job:${kind}`, () => work(progress))
    .then((result) => {
      job.status = 'ok';
      job.result = result || null;
      progress(`${action} finished`);
    })
    .catch((err) => {
      job.status = 'failed';
      job.error = err.message;
      progress(`${action} FAILED: ${err.message}`, 'error');
    })
    .finally(() => { job.endedAt = new Date().toISOString(); });
  return job;
}

const get = (kind) => jobs.get(kind) || null;

module.exports = { start, get };
