// Every `name.fn(` call in the lab-management-network code and the deploy
// code it hooks into must name a function the required module really
// exports. Caught after `identity.parseMac` (not exported) broke a real
// managed-lab deploy that no unit test exercised.
const { freshLabsDir } = require('./helpers');

freshLabsDir();
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIRS = ['lib/mgmt-net', 'lib/deploy', 'routes'];
const REQUIRE_RE = /const (\w+) = require\('(\.{1,2}\/[^']+)'\);/g;

function sourceFiles() {
  return DIRS.flatMap((dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js')).map((f) => path.join(ROOT, dir, f)));
}

test('cross-module calls resolve to exported functions', () => {
  const problems = [];
  for (const file of sourceFiles()) {
    const text = fs.readFileSync(file, 'utf-8');
    for (const [, name, spec] of text.matchAll(REQUIRE_RE)) {
      const mod = require(path.resolve(path.dirname(file), spec));
      const called = new Set([...text.matchAll(new RegExp(`(?<![.\\w])${name}\\.(\\w+)\\(`, 'g'))].map((m) => m[1]));
      for (const fn of called) {
        if (typeof mod[fn] !== 'function') problems.push(`${path.relative(ROOT, file)}: ${name}.${fn}() -- ${spec} has no such export`);
      }
    }
  }
  assert.deepEqual(problems, []);
});
