// Builds a file path under a base folder and refuses anything that would land
// outside it: "..", an absolute part, or a NUL byte. Every path made from a
// name that came from a request, a lab file, a runbook or a backup goes through
// here, so a bad name is a 400, never a file elsewhere on the volume -- even
// where the caller also validated the name (defence in depth, one check for
// scanners to recognise).
const path = require('path');

function insideDir(base, ...parts) {
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- this function is the containment check (startsWith(root) below)
  const root = path.resolve(base);
  const pieces = parts.map(String);
  if (pieces.some((p) => p.includes('\0'))) throw Object.assign(new Error('path contains a NUL byte'), { status: 400 });
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal -- checked on the next line
  const target = path.resolve(root, ...pieces);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw Object.assign(new Error(`"${pieces.join('/')}" is outside ${path.basename(root)}`), { status: 400 });
  }
  return target;
}

module.exports = { insideDir };
