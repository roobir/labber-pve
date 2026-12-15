// Settings -> About: fills the "This server" box (routes/about.js) each time
// the About panel is opened, so "running since" is never stale.
(function () {
  const navItem = document.querySelector('#settings-nav .settings-nav-item[data-panel="about"]');
  const box = document.getElementById('about-server');
  if (!navItem || !box) return;

  function line(label, value) {
    const row = document.createElement('div');
    row.style.marginTop = '0.4rem';
    const strong = Object.assign(document.createElement('strong'), { textContent: value });
    row.append(`${label}: `, strong);
    return row;
  }

  async function load() {
    try {
      const res = await fetch('/api/about');
      if (!res.ok) throw new Error(`status ${res.status}`);
      const about = await res.json();
      const rows = [line('Version', about.version)];
      if (about.commit) rows.push(line('Build', about.commit));
      rows.push(line('Running since', new Date(about.startedAt).toLocaleString()));
      box.replaceChildren(...rows);
    } catch (err) {
      box.textContent = `could not load server details (${err.message})`;
    }
  }

  navItem.addEventListener('click', load);
  // Read-only users land on About directly (public/js/role-gate.js clicks it).
})();
