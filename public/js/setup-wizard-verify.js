// Setup wizard, verify mode: renders the read-only report from
// POST /api/setup-wizard/verify (lib/setup-wizard/verify.js) -- sections of
// ok / warn / fail / info lines with totals -- and copies it as plain text,
// e.g. for a ticket or a note. Pure rendering; setup-wizard.js owns the flow.
(function () {
  const { el } = window.SetupWizardQuestions;
  const ORDER = { fail: 0, warn: 1, info: 2, ok: 3 };
  // Reuses the plan's check styles: a failed check looks like a blocking one.
  const STYLE = { fail: 'block', warn: 'warn', info: 'info', ok: 'ok' };
  const HEADLINE = {
    ok: 'Everything labber needs is in place.',
    warn: 'Labber works, but some things deserve a look.',
    fail: 'Some things labber needs are missing or broken. Answer the questions above and review the plan to fix them.',
  };

  let lastReport = null;

  function summaryText(report) {
    const t = report.totals;
    return `${HEADLINE[t.status]} ${t.fail} failed, ${t.warn} to check, ${t.ok} ok, ${t.info} notes -- checked ${new Date(report.checkedAt).toLocaleString()}.`;
  }

  function render({ summaryBox, reportBox }, report) {
    lastReport = report;
    summaryBox.textContent = summaryText(report);
    summaryBox.className = `setupwiz-check ${STYLE[report.totals.status]}`;
    reportBox.replaceChildren(...report.sections.map((s) => {
      const sorted = [...s.checks].sort((a, b) => ORDER[a.level] - ORDER[b.level]);
      return el('div', { class: 'setupwiz-verify-section' },
        el('div', { class: 'settings-section-title', text: s.title }),
        ...sorted.map((c) => el('div', { class: `setupwiz-check ${STYLE[c.level]}` },
          el('span', { class: 'tag', text: c.level }), document.createTextNode(c.message))));
    }));
  }

  function asText(report) {
    const lines = [`labber setup verify, ${report.checkedAt}`, summaryText(report), ''];
    for (const s of report.sections) {
      lines.push(`## ${s.title}`);
      for (const c of s.checks) lines.push(`[${c.level}] ${c.message}`);
      lines.push('');
    }
    return lines.join('\n');
  }

  // The async clipboard API exists only on https / localhost pages; labber is
  // often opened over plain http on a lab network, so fall back to a hidden
  // text field and the browser's copy command (still allowed on a click).
  function copyWithSelection(text) {
    const area = el('textarea', { readonly: 'readonly', style: 'position:fixed;top:0;left:0;opacity:0' });
    area.value = text;
    document.body.appendChild(area);
    area.select();
    const copied = document.execCommand('copy');
    area.remove();
    if (!copied) throw new Error('This browser did not allow copying: select the report and copy it by hand');
  }

  async function copy() {
    if (!lastReport) throw new Error('Run verify first');
    const text = asText(lastReport);
    if (window.isSecureContext && navigator.clipboard) {
      try { return await navigator.clipboard.writeText(text); } catch (err) { /* refused: try the fallback */ }
    }
    return copyWithSelection(text);
  }

  window.SetupWizardVerify = { render, copy };
})();
