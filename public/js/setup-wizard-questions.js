// Setup wizard, step 2: the questions this particular Proxmox raises, built
// from GET /api/setup-wizard/discover (node, labber's account, console
// access, disk storage, storages that already hold templates, VMIDs, and --
// only when they apply -- pending network changes and replacing an existing
// connection). Everything is built with textContent, never innerHTML, since
// names come from the Proxmox server. setup-wizard.js owns the flow.
(function () {
  const GiB = 1024 ** 3;

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'text') node.textContent = v;
      else if (k === 'checked' || k === 'value') node[k] = v;
      else node.setAttribute(k, v);
    }
    for (const c of children) if (c) node.appendChild(c);
    return node;
  }
  const field = (label, input, question) => el('label', question ? { 'data-question': question } : {}, document.createTextNode(label), input);
  const check = (id, label, checked, question) => el('label', { class: 'checkbox-label', 'data-question': question || id }, el('input', { type: 'checkbox', id, checked: !!checked }), document.createTextNode(label));
  const radio = (name, value, label, checked) => el('label', { class: 'checkbox-label' }, el('input', { type: 'radio', name, value, checked: !!checked }), document.createTextNode(label));
  const hint = (text) => el('div', { class: 'setupwiz-hint', text });
  const fieldset = (legend, ...children) => el('fieldset', { class: 'setupwiz-fieldset' }, el('legend', { text: legend }), ...children);
  const select = (id, options, selected) => {
    const s = el('select', { id });
    for (const [value, text] of options) s.appendChild(el('option', { value, text }));
    if (selected !== undefined) s.value = selected;
    return s;
  };
  const free = (s) => (s.avail === null ? '' : `, ${Math.floor(s.avail / GiB)} GiB free`);

  function summary(env) {
    const lines = [
      `Proxmox VE ${env.version.version}${env.cluster ? ` -- cluster "${env.cluster.name}", ${env.nodes.length} nodes` : ' -- single node'}`,
      `Signed in as ${env.admin.identity}`,
      env.pendingNetworkChanges ? `Node ${env.node} has network changes waiting to be applied` : null,
      Object.keys(env.users).length ? `Existing labber accounts: ${Object.entries(env.users).map(([id, u]) => `${id}${u.tokens.length ? ` (tokens: ${u.tokens.join(', ')})` : ''}`).join('; ')}` : null,
    ];
    return el('div', {}, ...lines.filter(Boolean).map((t) => el('div', { class: 'dim', style: 'font-size:var(--text-md)', text: t })));
  }

  function storageSection(env) {
    const fileStorages = env.storages.filter((s) => s.path && ['dir', 'nfs', 'cifs', 'btrfs', 'cephfs'].includes(s.type));
    const preferred = env.storages.find((s) => /labber/i.test(s.storage)) || null;
    const mode = preferred || !fileStorages.length ? 'existing' : 'create';
    const tplStorages = {};
    for (const t of env.templates) for (const s of t.storages) (tplStorages[s] = tplStorages[s] || []).push(`${t.vmid} ${t.name}`);
    return fieldset('Disk storage for golden templates and lab disks',
      el('div', { class: 'setupwiz-radios', 'data-question': 'storage' },
        radio('setupwiz-storage-mode', 'existing', 'use an existing storage', mode === 'existing'),
        radio('setupwiz-storage-mode', 'create', 'create a folder storage under an existing one', mode === 'create')),
      field('Existing storage', select('setupwiz-storage-id', env.storages.map((s) => [s.storage, `${s.storage} (${s.type}${s.shared ? ', shared' : ''}, ${s.content || 'no content'}${free(s)})`]), preferred ? preferred.storage : undefined), 'storage'),
      check('setupwiz-addcontent', 'Allow images / import / iso on it if missing', true, 'addContentTypes'),
      field('Parent storage (for a new one)', select('setupwiz-storage-parent', fileStorages.map((s) => [s.storage, `${s.storage} -> ${s.path}${free(s)}`])), 'storage'),
      field('New storage ID', el('input', { id: 'setupwiz-storage-newid', type: 'text', value: 'labber' }), 'storage'),
      field('Subfolder', el('input', { id: 'setupwiz-storage-subfolder', type: 'text', value: 'labber' }), 'storage'),
      Object.keys(tplStorages).length ? el('div', { 'data-question': 'templateStorages' },
        el('div', { class: 'dim', style: 'font-size:var(--text-md);margin-bottom:0.4rem', text: 'Templates already on this node live on these storages. Linked clones must land next to their template, so labber needs space there too:' }),
        ...Object.entries(tplStorages).map(([id, names]) => el('label', { class: 'checkbox-label' },
          el('input', { type: 'checkbox', class: 'setupwiz-tplstorage', value: id, checked: true }),
          document.createTextNode(`${id} -- ${names.slice(0, 4).join(', ')}${names.length > 4 ? ` +${names.length - 4}` : ''}`)))) : null,
      check('setupwiz-allowcreate', 'Also let labber create new storages later (broad: Datastore.Allocate on all storages)', false, 'allowStorageCreate'));
  }

  function render(form, envBox, env, { onNodeChange, configured }) {
    envBox.replaceChildren(summary(env));
    const nodeSelect = select('setupwiz-node', [['', '-- pick --'], ...env.nodes.map((n) => [n.node, `${n.node} (${n.status})`])], env.node);
    nodeSelect.addEventListener('change', () => onNodeChange(nodeSelect.value));
    form.replaceChildren(...[
      field('Proxmox node labber builds labs on', nodeSelect, 'node'),
      fieldset('Labber\'s own Proxmox account',
        field('User name (realm pve, created if missing)', el('input', { id: 'setupwiz-user', type: 'text', value: 'labber-pve' }), 'userName'),
        field('API token name', el('input', { id: 'setupwiz-token', type: 'text', value: 'labber' }), 'tokenName'),
        check('setupwiz-rotate', 'If the token exists, make a new one and delete the old one once the new one works (anything else using the old one stops working)', false, 'rotateToken'),
        env.acls.some((acl) => acl.path === '/')
          ? check('setupwiz-removebroad', 'Remove grants on / held by labber\'s account or its tokens (listed in the plan; put back if the run fails)', true, 'removeBroadGrants')
          : null,
        el('div', { 'data-question': 'consoleAccess' },
          radio('setupwiz-console', 'labber-user', 'Use this account for consoles too: new random password, stored like today\'s console password (recommended)', true),
          radio('setupwiz-console', 'keep', 'Keep the console account currently in Settings', false))),
      storageSection(env),
      fieldset('Template VMIDs (auto-pick range for new golden templates)',
        field('From', el('input', { id: 'setupwiz-vmid-start', type: 'number', value: '100' }), 'templateVmid'),
        field('To', el('input', { id: 'setupwiz-vmid-end', type: 'number', value: '299' }), 'templateVmid'),
        hint('Lab clones always use 9000-9999.')),
      env.pendingNetworkChanges ? check('setupwiz-acknet', `The pending network changes on ${env.node} are safe to go live when labber next creates a bridge`, false, 'acknowledgePendingNetwork') : null,
      configured ? check('setupwiz-replace', 'Replace labber\'s current Proxmox connection settings', false, 'replaceConnection') : null,
    ].filter(Boolean)); // replaceChildren would show a skipped (null) question as "null"
  }

  function collect(form) {
    const q = (sel) => form.querySelector(sel);
    const mode = (q('input[name="setupwiz-storage-mode"]:checked') || {}).value;
    return {
      node: q('#setupwiz-node').value,
      userName: q('#setupwiz-user').value.trim(),
      tokenName: q('#setupwiz-token').value.trim(),
      rotateToken: q('#setupwiz-rotate').checked,
      consoleAccess: (q('input[name="setupwiz-console"]:checked') || {}).value,
      storage: mode === 'create'
        ? { mode, parent: q('#setupwiz-storage-parent').value, id: q('#setupwiz-storage-newid').value.trim(), subfolder: q('#setupwiz-storage-subfolder').value.trim() }
        : { mode: 'existing', id: q('#setupwiz-storage-id').value },
      addContentTypes: q('#setupwiz-addcontent').checked,
      templateStorages: [...form.querySelectorAll('.setupwiz-tplstorage:checked')].map((i) => i.value),
      allowStorageCreate: q('#setupwiz-allowcreate').checked,
      acknowledgePendingNetwork: !!(q('#setupwiz-acknet') && q('#setupwiz-acknet').checked),
      removeBroadGrants: !!(q('#setupwiz-removebroad') && q('#setupwiz-removebroad').checked),
      replaceConnection: !!(q('#setupwiz-replace') && q('#setupwiz-replace').checked),
      templateVmidStart: q('#setupwiz-vmid-start').value,
      templateVmidEnd: q('#setupwiz-vmid-end').value,
    };
  }

  // Outlines every field a blocking check asked about.
  function markQuestions(form, checks) {
    const asked = new Set(checks.filter((c) => c.level === 'block' && c.question).map((c) => c.question));
    for (const node of form.querySelectorAll('[data-question]')) node.classList.toggle('setupwiz-question', asked.has(node.dataset.question));
  }

  window.SetupWizardQuestions = { render, collect, markQuestions, el };
})();
