// The image must hand /labs to labber's own user, because a new Docker volume takes over the
// owner of that folder. "COPY <folder> /labs" gives it to root, whatever its owner was.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

test('/labs reaches the image inside a copied parent folder, which keeps its owner', () => {
  const lines = fs.readFileSync(path.join(__dirname, '..', 'Dockerfile'), 'utf8').split('\n');
  const copies = lines.filter((line) => line.startsWith('COPY'));
  assert.deepStrictEqual(copies.filter((line) => /\s\/labs\/?$/.test(line)), []);
  assert.ok(copies.some((line) => /^COPY --from=\w+ \/out\/ \/$/.test(line)));
});
