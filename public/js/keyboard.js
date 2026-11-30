// Keyboard support that applies to every window (loaded right after
// window-manager.js): Escape to close, and Keyboard.asButton() for clickable
// non-button elements (settings nav, labs list).
// Escape: first closes an open card dropdown, otherwise presses the top
// window's own close button (so it behaves exactly like clicking it). Never
// while typing in a field -- a reflex Escape in the YAML editor must not
// hide unsaved edits.
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || e.defaultPrevented) return;
  const field = document.activeElement;
  if (field && (field.matches('input, textarea, select') || field.isContentEditable)) return;
  const openMenus = document.querySelectorAll('.card-dropdown-menu:not(.hidden)');
  if (openMenus.length) {
    openMenus.forEach((m) => m.classList.add('hidden'));
    return;
  }
  const open = [...document.querySelectorAll('.modal-overlay:not(.hidden)')];
  const top = open.sort((a, b) => Number(getComputedStyle(a).zIndex || 0) - Number(getComputedStyle(b).zIndex || 0)).pop();
  const closeBtn = top && top.querySelector('.term-close');
  if (closeBtn) closeBtn.click();
});

// A clickable div/span becomes reachable with Tab and activated with Enter
// or Space, like a real button.
window.Keyboard = {
  asButton(el) {
    el.setAttribute('role', 'button');
    el.tabIndex = 0;
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        el.click();
      }
    });
    return el;
  },
};
