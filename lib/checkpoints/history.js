const fs = require('fs');
const path = require('path');
const { insideDir } = require('../safe-path');
const { writeFileAtomic, readJsonOrDefault } = require('../atomic-write');

// The output of every checkpoint operation (take, retry, roll back, delete),
// kept on disk per lab in <LABS_DIR>/.checkpoints/<lab>.history.json, so the
// Checkpoints window's history still shows what happened after the page was
// closed, another operation ran, or the pod restarted. lib/lab-bridge.js only
// keeps the latest operation per lab, in memory.
//
// Entry: { id, action, name, user, startedAt, endedAt, result: ok|failed, error, lines }
// The newest MAX_ENTRIES per lab are kept, each with at most MAX_LINES lines
// (the end of a long log is the part that says how it went). An entry stays
// after its checkpoint is deleted: the history is about what was done.
const DIR = path.join(process.env.LABS_DIR || '/labs', '.checkpoints');
const MAX_ENTRIES = 50;
const MAX_LINES = 400;

function fileFor(lab) {
  if (/[/\\\0]/.test(String(lab))) throw new Error(`Invalid lab name: ${lab}`);
  return insideDir(DIR, `${lab}.history.json`);
}

// Newest first.
function list(lab) {
  return readJsonOrDefault(fileFor(lab), () => ({ entries: [] })).entries;
}

function append(lab, entry) {
  const lines = entry.lines.length > MAX_LINES
    ? [`... ${entry.lines.length - MAX_LINES} earlier line(s) not kept`, ...entry.lines.slice(-MAX_LINES)]
    : entry.lines;
  const entries = [{ ...entry, lines }, ...list(lab)].slice(0, MAX_ENTRIES);
  fs.mkdirSync(DIR, { recursive: true });
  writeFileAtomic(fileFor(lab), JSON.stringify({ entries }, null, 2), 'utf-8');
}

// Runs fn(onProgress) and records its output whatever the outcome. A failure
// to write the history is reported on the console, never instead of fn's own
// result: the operation itself already happened.
async function recorded(lab, { action, name, user }, onProgress, fn) {
  const lines = [];
  const startedAt = new Date().toISOString();
  const capture = (line) => { lines.push(line); onProgress(line); };
  const save = (result, error) => {
    try {
      append(lab, { id: `${Date.now()}`, action, name, user, startedAt, endedAt: new Date().toISOString(), result, error, lines });
    } catch (err) {
      console.error(`checkpoint history for ${lab} not saved: ${err.message}`);
    }
  };
  try {
    const value = await fn(capture);
    save('ok', null);
    return value;
  } catch (err) {
    capture(`ERROR: ${err.message}`);
    save('failed', err.message);
    throw err;
  }
}

module.exports = { list, append, recorded, MAX_ENTRIES, MAX_LINES };
