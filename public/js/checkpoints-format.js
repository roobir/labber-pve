// Small shared helpers for the Checkpoints window (checkpoints*.js): element
// building, sizes, times and the mode labels, so the table and the forms
// word things the same way.
window.CheckpointsFormat = (function () {
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function button(label, title, onClick, extraClass) {
    const b = el('button', `lab-action-btn${extraClass ? ` ${extraClass}` : ''}`, label);
    b.type = 'button';
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function gb(bytes) {
    if (bytes === null || bytes === undefined) return '?';
    return `${(bytes / 1024 ** 3).toFixed(bytes < 10 * 1024 ** 3 ? 1 : 0)} GB`;
  }

  // "3 h ago", "2 d ago" -- age is what matters when deciding what to delete.
  function ago(iso) {
    if (!iso) return '';
    const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
    if (minutes < 1) return 'just now';
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
    return `${Math.round(minutes / 1440)} d ago`;
  }

  function when(iso) {
    return iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }) : '';
  }

  const MODES = {
    exact: { label: 'exact', hint: 'with RAM: a rollback resumes every node running, where it was' },
    clean: { label: 'clean', hint: 'shut down, disks only: a rollback cold-boots the nodes' },
    backup: { label: 'backup', hint: 'a zstd backup of every node instead of a snapshot: any disk format, kept apart from the VMs; slower, a rollback restores and cold-boots' },
  };

  return { el, button, gb, ago, when, MODES };
})();
