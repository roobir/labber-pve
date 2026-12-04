// Minimal macOS-dock-style window manager shared by the labs/settings/
// templates modals: "minimize" hides a modal's overlay without touching
// whatever it's doing underneath (an in-flight upload, a deploy/destroy
// websocket stream) and drops a chip in the taskbar at the bottom of the
// page; clicking the chip restores it exactly as it was. Deliberately not
// per-modal logic duplicated three times -- each modal script just calls
// minimize()/restore()/isMinimized()/notify() with its own id.
//
// This module owns no knowledge of *what* a minimized window is doing --
// each modal script is still responsible for not stopping its own
// background work when hidden (the opposite of the old behavior, where
// e.g. labs.js's close button called ws.close()). notify() is how a modal
// script reports "something finished while you weren't looking" back up to
// here, which flashes the taskbar chip and fires a real OS notification if
// permission was ever granted.
window.WindowManager = (function () {
  const taskbar = document.getElementById('taskbar');
  const windows = new Map(); // id -> { overlayEl, chipEl }

  function updateTaskbarVisibility() {
    taskbar.classList.toggle('hidden', windows.size === 0);
  }

  // `options.lab` (a lab file or name) colours the chip like the lab's own
  // windows (lab-color.js), so minimized node windows stay tellable apart.
  function minimize(id, overlayEl, title, options = {}) {
    overlayEl.classList.add('hidden');

    let entry = windows.get(id);
    if (!entry) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'taskbar-chip';
      chip.addEventListener('click', () => restore(id));
      taskbar.appendChild(chip);
      entry = { overlayEl, chipEl: chip };
      windows.set(id, entry);
    }
    entry.chipEl.textContent = title;
    entry.chipEl.classList.toggle('taskbar-chip-lab', !!options.lab);
    if (options.lab) {
      entry.chipEl.style.setProperty('--lab', window.LabColor.labColor(options.lab));
      entry.chipEl.prepend(Object.assign(document.createElement('span'), { className: 'lab-swatch' }));
    }
    entry.chipEl.title = '';
    entry.chipEl.classList.remove('taskbar-chip-done', 'taskbar-chip-error');
    updateTaskbarVisibility();

    // Only worth asking at the moment someone actually uses the feature --
    // asking on page load (before the user has done anything) is the kind
    // of unprompted permission popup that just trains people to reflexively
    // dismiss it.
    if (window.Notification && Notification.permission === 'default') {
      Notification.requestPermission();
    }
  }

  function restore(id) {
    const entry = windows.get(id);
    if (!entry) return;
    entry.overlayEl.classList.remove('hidden');
    entry.chipEl.remove();
    windows.delete(id);
    updateTaskbarVisibility();
    window.dispatchEvent(new CustomEvent('wm:restored', { detail: { id } }));
  }

  function isMinimized(id) {
    return windows.has(id);
  }

  // No-op if `id` isn't currently minimized -- the modal's own UI is
  // already visible and already showing whatever this would report, no
  // need for a taskbar flash or an OS notification on top of that.
  function notify(id, message, isError) {
    const entry = windows.get(id);
    if (!entry) return;
    entry.chipEl.classList.add(isError ? 'taskbar-chip-error' : 'taskbar-chip-done');
    entry.chipEl.title = message;
    if (window.Notification && Notification.permission === 'granted') {
      new Notification(message);
    }
  }

  return { minimize, restore, isMinimized, notify, makeDraggable: window.WindowDrag.makeDraggable };
})();
