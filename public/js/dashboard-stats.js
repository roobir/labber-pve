// The dashboard's host tiles: Proxmox CPU, memory and disk with usage bars,
// and the banner shown when Proxmox can't be reached. Polls /api/stats every
// 10s (the server samples at that rate), skipping ticks while the tab is
// hidden; the lab grid's own 5s poll is dashboard.js.
(function () {
  const statCpu = document.getElementById('stat-cpu');
  const statMem = document.getElementById('stat-mem');
  const statDisk = document.getElementById('stat-disk');

  // Green under 70%, amber to 90%, red above -- on the number and its bar.
  function pctClass(pct) {
    if (pct >= 90) return 'crit';
    if (pct >= 70) return 'warn';
    return '';
  }

  function setPctStat(el, pct, title, label) {
    el.textContent = `${pct}%`;
    el.className = `stat-value ${pctClass(pct)}`;
    if (title) el.title = title;
    const tile = el.parentElement;
    const bar = tile.querySelector('.stat-bar b');
    bar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    bar.className = pctClass(pct);
    if (label) tile.querySelector('.stat-label').textContent = label;
  }
  const gb = (value) => (value >= 1000 ? `${(value / 1024).toFixed(1)} TB` : `${Math.round(value)} GB`);

  // Proxmox node CPU/mem/disk -- separate poll from /api/status below since
  // it's a different endpoint (/api/stats, shared with /api/public/stats),
  // polled on its own, slower timer (see the bottom of this file).
  // A banner instead of a silent wall of "unknown" node states when Proxmox
  // can't be reached (or isn't configured yet).
  const proxmoxBanner = document.getElementById('proxmox-banner');
  function showProxmoxHealth(health) {
    const down = health && health.reachable === false;
    proxmoxBanner.classList.toggle('hidden', !down);
    if (!down) return;
    const since = health.since ? ` since ${new Date(health.since).toLocaleTimeString()}` : '';
    proxmoxBanner.textContent = /not configured/i.test(health.error || '')
      ? 'Proxmox is not configured yet -- an admin adds it under settings -> Connection.'
      : `Can't reach Proxmox${since}: ${health.error}. Node states below may be out of date.`;
  }

  async function refreshHostStats() {
    let data;
    try {
      const res = await fetch('/api/stats');
      if (!res.ok) return;
      data = await res.json();
    } catch (err) {
      return; // leave last-known tiles in place
    }

    showProxmoxHealth(data.proxmox);
    const host = data.host;
    if (!host) {
      statCpu.textContent = '-';
      statMem.textContent = '-';
      statDisk.textContent = '-';
      return;
    }

    setPctStat(statCpu, host.cpu_percent, `load ${host.load['1m']} / ${host.load['5m']} / ${host.load['15m']}`);
    setPctStat(statMem, host.memory.used_pct, `${(host.memory.used_mb / 1024).toFixed(1)} / ${(host.memory.total_mb / 1024).toFixed(1)} GB`,
      `proxmox mem · ${gb(host.memory.used_mb / 1024)} / ${gb(host.memory.total_mb / 1024)}`);
    setPctStat(statDisk, host.disk.used_pct, `${host.disk.used_gb} / ${host.disk.total_gb} GB -- ${host.disk.path}`,
      `disk · ${gb(host.disk.used_gb)} / ${gb(host.disk.total_gb)}`);
  }

  refreshHostStats();
  setInterval(() => { if (!document.hidden) refreshHostStats(); }, 10000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refreshHostStats(); });
})();
