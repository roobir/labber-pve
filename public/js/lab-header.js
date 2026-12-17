// The dashboard's one-row lab header, and the compact list of labs that are
// not deployed. A deployed lab's header carries everything about the lab in
// one line: its colour (lab-color.js), name, how many nodes run, what kinds of
// node it has, its reservation, and the lab-wide buttons (lab-actions.js). It
// stays pinned at the top while that lab's cards scroll under it (CSS), so
// every card on screen has its lab named above it. Used by dashboard-cards.js.
(function () {
  const { labColor, labName } = window.LabColor;

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  // "2× paloalto_panos · 1× paloalto_panorama"
  function kindsSummary(nodes) {
    const counts = {};
    for (const node of nodes) counts[node.kind] = (counts[node.kind] || 0) + 1;
    return Object.entries(counts).sort().map(([kind, n]) => `${n}× ${kind}`).join(' · ');
  }

  function reservation(labFile, labStatus) {
    const holder = document.createElement('div');
    window.Reservations.render(holder, labFile, labStatus && labStatus.reservation, {
      compact: true,
      onChange: () => window.Dashboard && window.Dashboard.refresh(),
    });
    return holder;
  }

  function header(labFile, labStatus) {
    const nodes = Object.values(labStatus.nodes || {});
    const running = nodes.filter((n) => n.status === 'running').length;
    const head = el('div', 'lab-head');
    head.style.setProperty('--lab', labColor(labFile));

    const count = el('span', `lab-head-count${running ? ' some' : ''}`, `${running} / ${nodes.length} running`);

    // Two halves: the left one gives way first (the kinds list shortens to
    // "..."), so the buttons only wrap below when the window is truly narrow.
    const main = el('div', 'lab-head-main');
    main.append(el('span', 'lab-swatch'), el('h2', 'lab-head-name', labName(labFile)), count, el('span', 'lab-head-kinds', kindsSummary(nodes)));
    const side = el('div', 'lab-head-side');
    const actions = window.LabActions.bar(labFile, { running, total: nodes.length });
    actions.insertBefore(reservation(labFile, labStatus), actions.querySelector('.quiet'));
    side.append(actions);
    head.append(main, side);
    return head;
  }

  // One section for every lab file that is not deployed: name, reservation
  // and an editor shortcut per row, so they stay visible without competing
  // with the live labs above.
  // Same look as the deployed labs' navigation buttons (lab-actions.js).
  const quietButton = (b) => { b.classList.add('quiet'); return b; };

  function notDeployedSection(entries) {
    const section = el('section', 'lab-idle');
    section.append(el('h2', 'lab-idle-title', `not deployed · ${entries.length}`));
    for (const [labFile, labStatus] of entries) {
      const row = el('div', 'lab-idle-row');
      row.style.setProperty('--lab', labColor(labFile));
      row.append(
        el('span', 'lab-swatch'),
        el('span', 'lab-idle-name', labName(labFile)),
        el('span', 'lab-idle-spacer'),
        reservation(labFile, labStatus),
        quietButton(window.LabActions.button('editor', 'open this lab in the labs window', () => window.LabActions.openInEditor(labFile)))
      );
      section.append(row);
    }
    return section;
  }

  window.LabHeader = { header, notDeployedSection };
})();
