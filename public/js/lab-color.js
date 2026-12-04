// A fixed colour per lab, so a node can be matched to its lab at a glance: the
// dashboard's lab header and card stripes, console and web rp window title
// bars, taskbar chips and the lab lists all use it. The colour comes from a
// hash of the lab name (not list position), so it never changes while the lab
// exists and is the same in every window. The palette leaves out green, red
// and amber, which already mean running / error / warning in this UI.
// Also loadable by node:test (module.exports) for the hash tests.
(function (root) {
  const PALETTE = ['#4fa3ff', '#b392f0', '#2bc4d6', '#f27bb5', '#c8a27a', '#d0d0d0', '#8088ff', '#ff9f6e'];

  // "palo-prod-test.lab.yml" and "palo-prod-test" are the same lab.
  function labName(labFileOrName) {
    return String(labFileOrName || '').replace(/\.lab\.yml$/, '');
  }

  // FNV-1a: a tiny, well-spread string hash; stable across browsers.
  function labColor(labFileOrName) {
    let hash = 0x811c9dc5;
    for (const ch of labName(labFileOrName)) {
      hash ^= ch.codePointAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return PALETTE[hash % PALETTE.length];
  }

  // Title for a node's own window: swatch, node name, "· lab", then a dim
  // suffix such as "console" or "web UI". Built from DOM nodes, so names are
  // never parsed as HTML.
  function nodeTitle(nodeName, labFileOrName, suffix) {
    const frag = document.createDocumentFragment();
    const span = (className, text) => Object.assign(document.createElement('span'), { className, textContent: text });
    frag.append(span('lab-swatch', ''), span('title-node', nodeName), span('title-lab', ` · ${labName(labFileOrName)}`));
    if (suffix) frag.append(span('title-suffix', ` ${suffix}`));
    return frag;
  }

  const api = { PALETTE, labName, labColor, nodeTitle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.LabColor = api;
})(this);
