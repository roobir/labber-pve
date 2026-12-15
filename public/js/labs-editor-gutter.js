// The labs window's editor chrome: line numbers beside the YAML, an
// "unsaved" marker, and a status line (saved / unsaved, how many nodes and
// links the text names, cursor line and column). labs-editor.js sets the
// textarea's value when it loads or saves a lab; that is caught here by
// wrapping the value setter, so a programmatic set counts as "saved" and
// typing makes it "unsaved". The server still validates the YAML on save.
(function () {
  const yaml = document.getElementById('labs-yaml');
  const gutter = document.getElementById('labs-gutter');
  const status = document.getElementById('labs-status');
  const dirtyMark = document.getElementById('labs-dirty');
  if (!yaml || !gutter || !status) return;

  let saved = yaml.value;
  let shownLines = 0;
  const native = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
  Object.defineProperty(yaml, 'value', {
    get() { return native.get.call(this); },
    set(text) { native.set.call(this, text); saved = text; update(); },
  });

  // Counts the entries directly under the top-level `nodes:` map and the
  // `- ` items under `links:` -- a hint, not a parse.
  function counts(text) {
    let section = '';
    let nodes = 0;
    let links = 0;
    for (const line of text.split('\n')) {
      if (/^\S/.test(line)) section = line.replace(/:.*$/, '').trim();
      else if (section === 'nodes' && /^ {2}[^\s#-][^:]*:/.test(line)) nodes += 1;
      else if (section === 'links' && /^ {2}- /.test(line)) links += 1;
    }
    return { nodes, links };
  }

  function update() {
    const text = native.get.call(yaml);
    const lines = text.split('\n').length;
    if (shownLines !== lines) { shownLines = lines; gutter.textContent = Array.from({ length: lines }, (_, i) => i + 1).join('\n'); }
    gutter.scrollTop = yaml.scrollTop;
    const dirty = text !== saved;
    if (dirtyMark) dirtyMark.classList.toggle('hidden', !dirty);
    if (!text && yaml.disabled) { status.textContent = ''; return; }
    const { nodes, links } = counts(text);
    const before = text.slice(0, yaml.selectionStart).split('\n');
    status.textContent = `${dirty ? 'unsaved changes' : 'saved'} · ${nodes} node${nodes === 1 ? '' : 's'} · ${links} link${links === 1 ? '' : 's'} · ln ${before.length}, col ${before[before.length - 1].length + 1}`;
  }

  for (const event of ['input', 'keyup', 'click', 'select']) yaml.addEventListener(event, update);
  yaml.addEventListener('scroll', () => { gutter.scrollTop = yaml.scrollTop; });
  update();
})();
