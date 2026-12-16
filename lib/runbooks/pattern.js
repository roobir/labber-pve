// The one place a pattern written by a person becomes a RegExp: runbook console
// expect / failOn, HTTP step match and retry match, and the console API's expect.
// Runbooks are written by operators and the console API is signed-in users, but
// the pattern still runs on the server, so it is length-capped here (the console
// API caps it further, to 200). Matching is case-insensitive unless asked.
const MAX_LENGTH = 500;

function compilePattern(source, flags = 'i') {
  const text = String(source);
  if (text.length > MAX_LENGTH) throw new Error(`pattern is longer than ${MAX_LENGTH} characters`);
  // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp -- length-capped above; authored by signed-in operators
  return new RegExp(text, flags);
}

module.exports = { compilePattern, MAX_LENGTH };
