// The one place a pattern written by a person becomes a RegExp: runbook console
// expect / failOn, HTTP step match and retry match, and the console API's expect.
// Runbooks are written by operators and the console API is open to every
// signed-in user, and the pattern runs on the server. A length cap alone does
// not make that safe: a 10-character pattern like (a+)+$ can backtrack for
// hours on 40 characters of console output and freeze labber for everyone.
// So every match runs in a vm context with a time budget; V8 interrupts a
// runaway match there, and the caller gets an error naming the pattern instead.
// Matching is case-insensitive unless asked.
const vm = require('vm');

const MAX_LENGTH = 500;
const MATCH_BUDGET_MS = 250; // a normal prompt match takes microseconds, a 1 MB HTTP body a few ms

const sandbox = vm.createContext({ re: null, text: '' });
const runExec = new vm.Script('re.exec(text)');

class GuardedRegExp extends RegExp {
  // RegExp.prototype.test, match and the rest all go through exec(), so this
  // one override covers them. `plain` is an ordinary copy for the sandbox to
  // run, so the call there does not come back into this override.
  exec(text) {
    this.plain = this.plain || new RegExp(this.source, this.flags);
    this.plain.lastIndex = this.lastIndex;
    sandbox.re = this.plain;
    sandbox.text = String(text);
    try {
      const match = runExec.runInContext(sandbox, { timeout: MATCH_BUDGET_MS });
      this.lastIndex = this.plain.lastIndex;
      return match;
    } catch (err) {
      if (err.code !== 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw err;
      const message = `pattern /${this.source}/ took longer than ${MATCH_BUDGET_MS}ms to match and was stopped -- simplify it (avoid nested repeats like (a+)+)`;
      throw Object.assign(new Error(message), { code: 'PATTERN_TOO_SLOW', status: 400 });
    } finally {
      sandbox.re = null;
      sandbox.text = '';
    }
  }
}

function compilePattern(source, flags = 'i') {
  const text = String(source);
  if (text.length > MAX_LENGTH) throw new Error(`pattern is longer than ${MAX_LENGTH} characters`);
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- length-capped, and every match is time-boxed by GuardedRegExp
  return new GuardedRegExp(text, flags);
}

module.exports = { compilePattern, MAX_LENGTH, MATCH_BUDGET_MS };
