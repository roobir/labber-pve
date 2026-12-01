// Setup wizard, steps 3 and 4: shows the dry-run plan (checks, then every
// change with create / update / keep) from POST /api/setup-wizard/plan, and
// afterwards each step's result from /apply, including anything undone after
// a failure. Pure rendering; setup-wizard.js owns the flow.
(function () {
  const { el } = window.SetupWizardQuestions;
  const ORDER = { block: 0, warn: 1, info: 2, ok: 3 };
  const TAGS = { block: 'blocks', warn: 'check', info: 'note', ok: 'ok' };

  function renderChecks(box, checks) {
    const sorted = [...checks].sort((a, b) => ORDER[a.level] - ORDER[b.level]);
    box.replaceChildren(...sorted.map((c) => el('div', { class: `setupwiz-check ${c.level}` },
      el('span', { class: 'tag', text: TAGS[c.level] }), document.createTextNode(c.message))));
  }

  function renderSteps(list, steps) {
    list.replaceChildren(...steps.map((s) => {
      const action = s.action || 'do';
      const item = el('li', { class: action === 'keep' ? 'keep' : '' });
      item.textContent = action === 'keep' ? `already in place: ${s.summary}` : s.summary;
      if (s.type === 'token-retire') item.appendChild(el('strong', { text: ' -- anything else using it stops working' }));
      if (s.type === 'acl-remove') item.appendChild(el('strong', { text: ' -- labber is then limited to the roles above' }));
      return item;
    }));
  }

  // Returns true when the plan can be applied.
  function renderPlan({ checksBox, stepsList, confirmBox }, plan) {
    renderChecks(checksBox, plan.checks);
    renderSteps(stepsList, plan.steps);
    confirmBox.classList.toggle('hidden', !plan.ready);
    return plan.ready;
  }

  function renderResults(list, outcome) {
    list.replaceChildren(...outcome.results.map((r) => {
      const item = el('li', { class: r.result.replace(' ', '-') });
      item.textContent = `${r.result}: ${r.summary}${r.error ? ` -- ${r.error}` : ''}`;
      return item;
    }));
    const tail = outcome.ok
      ? `Done. Labber now uses ${outcome.tokenId} on node ${outcome.node} with disk storage ${outcome.storage}. The admin login has been forgotten.`
      : 'Nothing was saved in labber. Changes made in this run were undone where possible (see above); fix the cause and review the plan again.';
    list.appendChild(el('li', { class: outcome.ok ? 'done' : 'failed', text: tail }));
  }

  window.SetupWizardPlan = { renderPlan, renderResults };
})();
