// Click-drag window moving for every modal and node window (labs, settings,
// topology, console, web rp ...). Split out of window-manager.js, which
// re-exports it as WindowManager.makeDraggable so callers did not change.
window.WindowDrag = (function () {
  // Click-drag anywhere on a window's titlebar (except its own
  // close/minimize buttons) repositions the whole .term-window. Position is
  // tracked purely via left/top -- deliberately not `transform`, since the
  // open/close/minimize/restore pop animation (style.css's
  // `.modal-overlay.hidden .term-window` rule) already owns `transform`
  // (scale + translateY); using a different property for drag position
  // means the two never fight over the same CSS declaration, and both can
  // be mid-transition at once (e.g. minimizing a window you've already
  // dragged off-center) without one clobbering the other.
  //
  // The window starts centered by its overlay's own flexbox (untouched
  // until the first drag) -- the first mousedown reads its current
  // on-screen rect and switches it to `position: fixed` pinned at that
  // exact spot before tracking movement, so it doesn't jump on the first
  // pixel of drag.
  function makeDraggable(windowEl, titlebarEl) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    function onPointerDown(e) {
      if (e.target.closest('button')) return; // let close/minimize clicks through untouched
      dragging = true;

      const rect = windowEl.getBoundingClientRect();
      if (windowEl.style.position !== 'fixed') {
        windowEl.style.position = 'fixed';
        windowEl.style.margin = '0';
        windowEl.style.left = `${rect.left}px`;
        windowEl.style.top = `${rect.top}px`;
      }
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      titlebarEl.classList.add('dragging');
      document.body.style.userSelect = 'none'; // stray text selection while dragging is the classic drag-UX papercut

      // The "web rp" window embeds a cross-origin <iframe> covering nearly
      // its whole body -- once the pointer crosses into it mid-drag, mouse
      // events start going to the iframe's own document instead of
      // bubbling to this window's mousemove listener, and the drag
      // silently stops tracking. Disabling pointer-events on any iframe
      // inside the window being dragged keeps every event landing on this
      // document for the duration; restored on mouseup.
      for (const frame of windowEl.querySelectorAll('iframe')) {
        frame.style.pointerEvents = 'none';
      }
      e.preventDefault();
    }

    function onPointerMove(e) {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      // Clamped so the titlebar can never be dragged fully off-screen --
      // a fixed-position window with no visible titlebar left to grab
      // would otherwise be unrecoverable without a page reload.
      const maxLeft = window.innerWidth - 80;
      const maxTop = window.innerHeight - 40;
      const minLeft = -(windowEl.offsetWidth - 120);
      windowEl.style.left = `${Math.min(Math.max(startLeft + dx, minLeft), maxLeft)}px`;
      windowEl.style.top = `${Math.min(Math.max(startTop + dy, 0), maxTop)}px`;
    }

    function onPointerUp() {
      if (!dragging) return;
      dragging = false;
      titlebarEl.classList.remove('dragging');
      document.body.style.userSelect = '';
      for (const frame of windowEl.querySelectorAll('iframe')) {
        frame.style.pointerEvents = '';
      }
    }

    titlebarEl.addEventListener('mousedown', onPointerDown);
    window.addEventListener('mousemove', onPointerMove);
    window.addEventListener('mouseup', onPointerUp);
  }

  return { makeDraggable };
})();
