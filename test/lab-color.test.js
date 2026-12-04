// Per-lab colours (public/js/lab-color.js): stable per name, the same for the
// lab file and the bare name, always from the palette, and spread across it.
const test = require('node:test');
const assert = require('node:assert');
const { labColor, labName, PALETTE } = require('../public/js/lab-color.js');

test('a lab keeps its colour, whether named by file or by name', () => {
  assert.strictEqual(labColor('palo-prod-test.lab.yml'), labColor('palo-prod-test'));
  assert.strictEqual(labColor('palo-prod-test'), labColor('palo-prod-test'));
  assert.strictEqual(labName('a.lab.yml'), 'a');
});

test('colours always come from the palette, with no green/red/amber in it', () => {
  for (const name of ['', 'x', 'f5-prod-test', 'smoke-test2-f5cluster', 'ÄÖ lab']) assert.ok(PALETTE.includes(labColor(name)));
  for (const reserved of ['#27c93f', '#ff5f56', '#e8b339']) assert.ok(!PALETTE.includes(reserved));
});

test('lab names spread over most of the palette', () => {
  const used = new Set(Array.from({ length: 40 }, (_, i) => labColor(`lab-${i}`)));
  assert.ok(used.size >= PALETTE.length - 1, `only ${used.size} colours used`);
});
