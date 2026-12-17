// Renders one deployed lab for the main dashboard: its one-row header
// (lab-header.js) and a grid of node cards, each striped in the lab's colour
// (lab-color.js); the table view is dashboard-table.js. The card's mgmt-IP editor,
// power/dropdown menus and UUID/MAC identity panel live in card-ip.js,
// card-menu.js and card-identity.js; this file assembles them into cards.
// dashboard.js owns the polling loop and calls `window.DashboardCards.labGroup`;
// the pieces call back into `window.Dashboard.refresh()` after a change,
// same window.X cross-file convention as labs-editor.js.
(function () {
  const { escapeHtml, formatHostPort } = window.CardUtil;
  const { makeDropdown, powerNode } = window.CardMenu;
  const renderIpControl = window.CardIp.render;
  const loadIdentityPanel = window.CardIdentity.load;

  // Fetched once at load (gui.js's window.guiDomain(), cached there too) --
  // gates whether nodeCard() offers the "web rp" button at all. Not
  // re-fetched on every 5s poll: a Settings-page change to this value while
  // the dashboard is already open just needs a page reload to pick up, same
  // tradeoff labs-wizard.js already makes for its own cached vendor/bridge
  // lists.
  let cachedGuiDomain = '';
  window.guiDomain().then((d) => { cachedGuiDomain = d; });

  function menuItem(menu, label, title, onClick, minRole) {
    const item = Object.assign(document.createElement('button'), { type: 'button', textContent: label, title: title || '' });
    item.addEventListener('click', onClick);
    if (minRole) window.Role.mark(item, minRole);
    menu.appendChild(item);
    return item;
  }

  // Console and web ui are the everyday actions, so they are buttons; the
  // rest sits in the ⋯ menu under two headings: Maintenance (identity, node
  // power -- operators) and Access (web rp, when a GUI domain is set).
  function nodeCard(labFile, nodeName, node) {
    const el = document.createElement('div');
    el.className = 'card';
    el.style.setProperty('--lab', window.LabColor.labColor(labFile));
    const running = node.status === 'running';
    const state = escapeHtml(node.status || 'unknown');

    el.innerHTML = `
      <div class="card-top">
        <span class="dot ${running ? 'running' : ''}" role="img" title="${state}" aria-label="${state}"></span>
        <span class="card-name">${escapeHtml(nodeName)}</span>
        <span class="card-status ${running ? 'running' : ''}">${state}</span>
      </div>
      <div class="card-meta" title="${escapeHtml(node.kind)} · vmid ${Number(node.vmid)}${node.managed ? ' · managed' : ''}">${escapeHtml(node.kind)} &middot; vmid ${Number(node.vmid)}${node.managed ? ' &middot; managed' : ''}</div>
      <div class="card-actions"></div>
      <div class="card-ip"></div>
      <div class="card-identity hidden"></div>
    `;
    const actions = el.querySelector('.card-actions');
    const webTarget = () => {
      // A node on the labber-managed lab network isn't reachable from a browser
      // directly; its https forward on the gateway is (when forwards are on).
      const viaGateway = node.managed && node.managed.access.https && (Number(node.mgmtPort) || 443) === 443 ? node.managed.access.https : null;
      return `https://${viaGateway || formatHostPort(node.mgmtIp, Number(node.mgmtPort) || 443)}/`;
    };
    if (running) {
      const consoleBtn = Object.assign(document.createElement('button'), { type: 'button', className: 'card-primary', textContent: 'console' });
      consoleBtn.addEventListener('click', () => window.openConsole(labFile, nodeName));
      actions.appendChild(consoleBtn);
      if (node.mgmtIp) {
        const webBtn = Object.assign(document.createElement('button'), { type: 'button', textContent: 'web ui' });
        webBtn.addEventListener('click', () => window.open(webTarget(), '_blank'));
        actions.appendChild(webBtn);
      }
    }
    actions.appendChild(Object.assign(document.createElement('span'), { className: 'card-actions-spacer' }));

    const more = makeDropdown('⋯', `more for ${nodeName}`);
    window.CardMenu.heading(more.menu, 'Maintenance', 'operator');
    menuItem(more.menu, 'identity', "view/anchor this node's UUID + MAC -- some vendor licenses are keyed to these and Proxmox re-randomizes them on every redeploy unless pinned", () => {
      const panel = el.querySelector('.card-identity');
      const willShow = panel.classList.contains('hidden');
      panel.classList.toggle('hidden');
      if (willShow) loadIdentityPanel(panel, labFile, nodeName);
    }, 'operator');
    const power = running
      ? menuItem(more.menu, 'shutdown', 'gracefully shut down this node for maintenance (wiring and state are kept)', () => powerNode(labFile, nodeName, 'stop', power), 'operator')
      : menuItem(more.menu, 'start', 'start this node', () => powerNode(labFile, nodeName, 'start', power), 'operator');
    // web rp needs a GUI domain (the gui-proxy listener) and an mgmt IP to point the frame at.
    if (!(running && node.mgmtIp && cachedGuiDomain)) window.Role.mark(more.wrap, 'operator'); // nothing in it for read-only
    else {
      window.CardMenu.heading(more.menu, 'Access');
      menuItem(more.menu, 'web rp', "open this node's web UI in-page, via the gui-proxy reverse proxy", () => window.openEmbeddedGui({ lab: labFile.replace(/\.lab\.yml$/, ''), name: nodeName }));
    }
    actions.appendChild(more.wrap);
    if (running) renderIpControl(el.querySelector('.card-ip'), labFile, nodeName, node);
    return el;
  }

  function labGroup(labFile, labStatus) {
    const wrap = document.createElement('section');
    wrap.className = 'lab-group';
    wrap.appendChild(window.LabHeader.header(labFile, labStatus));

    const cardGrid = document.createElement('div');
    cardGrid.className = 'lab-cards';
    for (const [nodeName, node] of Object.entries(labStatus.nodes)) {
      cardGrid.appendChild(nodeCard(labFile, nodeName, node));
    }
    wrap.appendChild(cardGrid);
    return wrap;
  }

  window.DashboardCards = { labGroup };
})();
