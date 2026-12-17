// One-shot console exchange for the API (and the labber MCP tools): open a
// node's serial console, optionally press Enter to see the current screen,
// then type each command and wait for `expect` (a regex, usually the prompt)
// or for the device to go quiet, and return what it printed per command.
//
// Takes the node's console lock the way a runbook does (lib/console-locks.js),
// so it never types into a console a person has open or a runbook is driving:
// that is a 409 naming who holds it. Commands are not logged anywhere (they
// may hold passwords); the audit entry records only how many were sent.
const crypto = require('crypto');
const labManager = require('./lab-manager');
const consoleLocks = require('./console-locks');
const { openConsoleSession, resolveVmid } = require('./console-session');
const { Expecter } = require('./runbooks/expect');
const { compilePattern } = require('./runbooks/pattern');

const defaultDeps = { resolveVmid: (lab, node) => resolveVmid(labManager, lab, node), openConsoleSession };
// expectLength: the caller's regex runs on the server, so keep it to a prompt-sized pattern.
const LIMITS = { commands: 50, commandLength: 2000, expectLength: 200, timeoutSeconds: 300, settleSeconds: 30 };
const SEND_DELAY_MS = 200; // appliance shells drop input typed too fast

function validate(body) {
  const commands = body.commands === undefined ? [] : body.commands;
  if (!Array.isArray(commands) || commands.some((c) => typeof c !== 'string')) throw Object.assign(new Error('commands must be a list of strings'), { status: 400 });
  if (commands.length > LIMITS.commands) throw Object.assign(new Error(`at most ${LIMITS.commands} commands per call`), { status: 400 });
  if (commands.some((c) => c.length > LIMITS.commandLength)) throw Object.assign(new Error(`each command is at most ${LIMITS.commandLength} characters`), { status: 400 });
  let expect = null;
  if (body.expect) {
    if (String(body.expect).length > LIMITS.expectLength) throw Object.assign(new Error(`expect is at most ${LIMITS.expectLength} characters (a prompt pattern)`), { status: 400 });
    try { expect = compilePattern(body.expect); } catch (err) { throw Object.assign(new Error(`expect is not a valid regex: ${err.message}`), { status: 400 }); }
  }
  const timeoutSeconds = Math.min(Number(body.timeoutSeconds) || 30, LIMITS.timeoutSeconds);
  const settleSeconds = Math.min(Number(body.settleSeconds) || 2, LIMITS.settleSeconds);
  return { commands, expect, timeoutMs: timeoutSeconds * 1000, settleMs: settleSeconds * 1000, wake: body.wake !== false };
}

const tidy = (text) => text.replace(/\r/g, '').replace(/\n{3,}/g, '\n\n').trimEnd();

// -> { screen, results: [{ command, output, matched }] }
async function exec({ lab, node, user, body, deps = defaultDeps }) {
  const options = validate(body || {});
  const vmid = await deps.resolveVmid(lab, node);
  const controller = new AbortController();
  const lock = consoleLocks.acquireRunbook(consoleLocks.lockKey(lab, node), {
    runId: `api-${crypto.randomBytes(4).toString('hex')}`, runbook: 'console command (API)', user, abort: (reason) => controller.abort(reason),
  });
  if (!lock.ok) throw Object.assign(new Error('the console is in use'), { status: 409, holder: lock.holder });
  const expecter = new Expecter();
  let session;
  try {
    session = await deps.openConsoleSession(vmid, { onData: (data) => expecter.feed(data), onClose: () => {}, onError: () => {} });
    const wait = async () => {
      const limits = { timeoutMs: options.timeoutMs, signal: controller.signal };
      if (options.expect) {
        // A timeout means "no match" (matched: false); a stopped runaway pattern is the caller's error.
        try { await expecter.expect(options.expect, limits); return true; } catch (err) { if (err.message === 'aborted' || err.code === 'PATTERN_TOO_SLOW') throw err; return false; }
      }
      await expecter.quiet(options.settleMs, limits).catch((err) => { if (err.message === 'aborted') throw err; });
      return null;
    };
    let screen = '';
    // quiet() measures from the last output, so each send restarts that clock:
    // otherwise an old screen would count as "already quiet" before the reply.
    const send = (text) => { expecter.lastFeed = Date.now(); session.send(text); };
    if (options.wake) {
      send('\r');
      await expecter.quiet(options.settleMs, { timeoutMs: Math.min(options.timeoutMs, 15000), signal: controller.signal }).catch(() => {});
      screen = tidy(expecter.transcript);
    }
    const results = [];
    for (const command of options.commands) {
      // Forget earlier output: the previous prompt is still in the buffer and
      // would satisfy `expect` before this command's reply arrives.
      expecter.resetTranscript();
      expecter.buffer = '';
      await new Promise((resolve) => setTimeout(resolve, SEND_DELAY_MS));
      send(`${command}\r`);
      const matched = await wait();
      results.push({ command, output: tidy(expecter.transcript), matched });
    }
    return { screen, results };
  } finally {
    if (session) session.close();
    lock.release();
  }
}

module.exports = { exec, validate, LIMITS };
