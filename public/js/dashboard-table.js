// The dashboard's view toolbar and table view. Cards stay the default; the
// table shows one row per node (lab, node, type, state, mgmt address, vmid)
// grouped by lab or flat, sortable by clicking a heading. The choice of view,
// grouping and sort is remembered in this browser; the filter matches lab,
// node, type and address in either view. dashboard.js calls options(),
// filterEntries() and table(); a toolbar change calls Dashboard.render().
(function () {
  const KEY = 'labber.dashboard.view';
  const COLUMNS = [['lab', 'lab'], ['name', 'node'], ['kind', 'type'], ['status', 'state'], ['ip', 'mgmt'], ['vmid', 'vmid']];
  const saved = (() => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } })();
  const state = { mode: saved.mode === 'table' ? 'table' : 'cards', group: saved.group === 'none' ? 'none' : 'lab', sort: saved.sort || 'lab', dir: saved.dir === -1 ? -1 : 1, filter: '' };
  const { labColor, labName } = window.LabColor;

  const remember = () => localStorage.setItem(KEY, JSON.stringify({ mode: state.mode, group: state.group, sort: state.sort, dir: state.dir }));
  const el = (tag, className, text) => Object.assign(document.createElement(tag), className ? { className } : {}, text !== undefined ? { textContent: text } : {});

  function syncToolbar() {
    for (const b of document.querySelectorAll('#dash-view button')) b.setAttribute('aria-pressed', String(b.dataset.v === state.mode));
    for (const b of document.querySelectorAll('#dash-group button')) b.setAttribute('aria-pressed', String(b.dataset.g === state.group));
    document.getElementById('dash-toolbar').classList.toggle('cards-mode', state.mode === 'cards');
  }
  const changed = () => { remember(); syncToolbar(); window.Dashboard.render(); };
  document.getElementById('dash-view').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { state.mode = b.dataset.v; changed(); } });
  document.getElementById('dash-group').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { state.group = b.dataset.g; changed(); } });
  // Chrome's password manager takes the dashboard's only text box for a
  // username and fills the saved login into it, which hid every node. Typing,
  // pasting and deleting carry an inputType; autofill does not, so a value that
  // arrives without one is thrown away (clearing with the search box's x is fine).
  document.getElementById('dash-filter').addEventListener('input', (e) => {
    if (!e.inputType && e.target.value) e.target.value = '';
    state.filter = e.target.value.trim().toLowerCase();
    window.Dashboard.render();
  });
  syncToolbar();

  // Keeps only the nodes that match the filter, and only labs with a match.
  function filterEntries(entries, filter) {
    if (!filter) return entries;
    return entries.map(([labFile, lab]) => {
      const nodes = Object.fromEntries(Object.entries(lab.nodes || {}).filter(([name, n]) =>
        [labName(labFile), name, n.kind, n.mgmtIp].some((v) => String(v || '').toLowerCase().includes(filter))));
      return [labFile, { ...lab, nodes }];
    }).filter(([, lab]) => Object.keys(lab.nodes).length);
  }

  const shownColumns = () => (state.group === 'lab' ? COLUMNS.filter(([key]) => key !== 'lab') : COLUMNS);

  function actionsCell(labFile, name, node) {
    const cell = el('td', 'tbl-acts');
    const add = (label, onClick, minRole, primary) => {
      const b = el('button', primary ? 'card-primary' : '', label);
      b.type = 'button';
      b.addEventListener('click', onClick);
      if (minRole) window.Role.mark(b, minRole);
      cell.append(b);
      return b;
    };
    const running = node.status === 'running';
    if (running) add('console', () => window.openConsole(labFile, name), null, true);
    if (running && node.mgmtIp) add('web ui', () => window.open(`https://${window.CardUtil.formatHostPort(node.mgmtIp, Number(node.mgmtPort) || 443)}/`, '_blank'));
    const power = add(running ? 'stop' : 'start', () => window.CardMenu.powerNode(labFile, name, running ? 'stop' : 'start', power), 'operator');
    if (running) power.classList.add('tbl-stop'); // set apart and red: it shuts the VM down

    return cell;
  }

  function nodeRow(row) {
    const tr = el('tr', 'tbl-node');
    tr.style.setProperty('--lab', labColor(row.labFile));
    const status = el('td');
    status.append(el('span', `dot ${row.node.status === 'running' ? 'running' : ''}`), ` ${row.status}`);
    // Grouped by lab, the group row already names the lab: no lab cell per node.
    if (state.group !== 'lab') tr.append(el('td', 'tbl-lab', row.lab));
    tr.append(Object.assign(el('td'), { innerHTML: `<b>${window.CardUtil.escapeHtml(row.name)}</b>` }),
      el('td', 'dim', row.kind), status, el('td', row.ip ? '' : 'dim', row.ip || '--'), el('td', 'dim', String(row.vmid)), actionsCell(row.labFile, row.name, row.node));
    return tr;
  }

  function groupRow(labFile, lab) {
    const nodes = Object.values(lab.nodes);
    const td = el('td');
    td.colSpan = shownColumns().length + 1;
    td.append(window.LabHeader.header(labFile, { ...lab, nodes: lab.nodes }));
    const tr = el('tr', 'tbl-group');
    tr.style.setProperty('--lab', labColor(labFile));
    tr.dataset.count = String(nodes.length);
    tr.append(td);
    return tr;
  }

  function table(entries) {
    const rows = entries.flatMap(([labFile, lab]) => Object.entries(lab.nodes).map(([name, node]) => ({
      labFile, node, name, lab: labName(labFile), kind: node.kind, status: node.status || 'unknown', vmid: Number(node.vmid) || 0,
      ip: node.mgmtIp ? window.CardUtil.formatHostPort(node.mgmtIp, Number(node.mgmtPort) || 443) : '',
    })));
    const compare = (a, b) => (a[state.sort] > b[state.sort] ? 1 : a[state.sort] < b[state.sort] ? -1 : 0) * state.dir || (a.name > b.name ? 1 : -1);
    rows.sort(compare);
    const head = el('tr');
    for (const [key, label] of shownColumns()) {
      const th = el('th', 'tbl-sort', label);
      if (state.sort === key) th.append(el('span', 'tbl-arrow', state.dir > 0 ? ' ▲' : ' ▼'));
      th.addEventListener('click', () => { if (state.sort === key) state.dir = -state.dir; else { state.sort = key; state.dir = 1; } changed(); });
      head.append(th);
    }
    head.append(el('th'));
    const body = el('tbody');
    if (state.group === 'lab') {
      for (const [labFile, lab] of entries) {
        body.append(groupRow(labFile, lab), ...rows.filter((r) => r.labFile === labFile).map(nodeRow));
      }
    } else body.append(...rows.map(nodeRow));
    const wrap = el('div', 'tbl-wrap');
    const tableEl = el('table', 'node-table');
    tableEl.createTHead().append(head);
    tableEl.append(body);
    wrap.append(tableEl);
    return wrap;
  }

  window.DashboardTable = { options: () => ({ ...state }), filterEntries, table };
})();
