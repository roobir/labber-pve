// Proxmox tag rules for lab VMs (lib/deploy/vm-tags.js): the labber + lab-<name>
// pair is added, other tags survive, a stale lab tag is replaced, and names
// that are not valid PVE tags are made valid.
const test = require('node:test');
const assert = require('node:assert');
const { desiredTags, tagsMatch, labTag, parseTags } = require('../lib/deploy/vm-tags');

test('a fresh clone gets labber + its lab tag', () => {
  assert.strictEqual(desiredTags(undefined, 'palo-prod-test'), 'lab-palo-prod-test;labber');
});

test('tags copied from the template or added by hand are kept', () => {
  assert.strictEqual(desiredTags('golden;Customer-A', 'f5-lab'), 'customer-a;golden;lab-f5-lab;labber');
});

test('a lab tag from another lab name is replaced, not added to', () => {
  assert.strictEqual(desiredTags('labber;lab-old-name;keep', 'new-name'), 'keep;lab-new-name;labber');
});

test('lab names are turned into valid PVE tags', () => {
  assert.strictEqual(labTag('My Lab_01'), 'lab-my-lab_01');
  assert.match(labTag('ÄÖ lab!'), /^[a-z0-9_][a-z0-9_+.-]*$/);
});

test('PVE separators (; , space) all parse', () => {
  assert.deepStrictEqual(parseTags('a;b,c d'), ['a', 'b', 'c', 'd']);
});

test('tagsMatch ignores order and spots missing or stale tags', () => {
  assert.strictEqual(tagsMatch('labber;lab-x', 'x'), true);
  assert.strictEqual(tagsMatch('lab-x;labber', 'x'), true);
  assert.strictEqual(tagsMatch('labber', 'x'), false);
  assert.strictEqual(tagsMatch('labber;lab-y', 'x'), false);
  assert.strictEqual(tagsMatch('', 'x'), false);
});
