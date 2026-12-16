// The containment and pattern guards added after the 0.7.0 scans: file paths
// stay inside their folder, user patterns are length-capped, and template
// lookups never walk into Object's prototype.
const test = require('node:test');
const assert = require('node:assert');
const { insideDir } = require('../lib/safe-path');
const { compilePattern, MAX_LENGTH } = require('../lib/runbooks/pattern');

test('insideDir keeps paths inside their base folder', () => {
  assert.strictEqual(insideDir('/labs', 'edge.lab.yml'), '/labs/edge.lab.yml');
  assert.strictEqual(insideDir('/labs', '.state', 'x.json'), '/labs/.state/x.json');
  for (const bad of ['../etc/passwd', '/etc/passwd', 'a/../../b', 'x\0y']) {
    assert.throws(() => insideDir('/labs', bad), (err) => err.status === 400, bad);
  }
});

test('patterns written by people are length-capped', () => {
  assert.ok(compilePattern('#\\s*$').test('fw1 # '));
  assert.throws(() => compilePattern('a'.repeat(MAX_LENGTH + 1)), /longer than/);
});

test('template lookups ignore inherited properties', () => {
  const { render, getPath } = require('../lib/runbooks/template');
  const ctx = { inputs: { host: 'fw1' } };
  assert.strictEqual(getPath(ctx, 'inputs.__proto__'), undefined);
  assert.strictEqual(getPath(ctx, 'inputs.constructor'), undefined);
  assert.throws(() => render('{{inputs.__proto__.toString}}', ctx), /unknown variable/);
  assert.strictEqual(render('{{inputs.host}}', ctx), 'fw1');
});
