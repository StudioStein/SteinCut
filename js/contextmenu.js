/** Menu de contexto global (botão direito). */
import { h, icon } from './util.js';

let menuEl = null;
let cleanup = null;

export function closeMenu() {
  if (!menuEl) return;
  menuEl.remove();
  menuEl = null;
  cleanup?.();
  cleanup = null;
}

function onDocDown(e) {
  if (menuEl && !menuEl.contains(e.target)) closeMenu();
}
function onKey(e) {
  if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
}
function onScroll() { closeMenu(); }

/**
 * Abre um menu em (x, y).
 * item = { label, icon?, shortcut?, danger?, disabled?, checked?, action? } | { separator: true }
 */
export function openMenu(x, y, items) {
  closeMenu();
  const el = h('div.ctx-menu', { role: 'menu' });
  for (const it of items || []) {
    if (!it) continue;
    if (it.separator) { el.append(h('div.ctx-sep')); continue; }
    const btn = h('button.ctx-item', {
      type: 'button',
      role: 'menuitem',
      class: [it.danger ? 'danger' : '', it.checked ? 'checked' : '', it.disabled ? 'is-disabled' : ''].filter(Boolean).join(' ') || null,
      disabled: !!it.disabled,
      tabindex: '-1',
    },
      it.icon ? icon(it.icon, 'ic sm') : h('span.ctx-ico'),
      h('span.ctx-label', it.label),
      it.shortcut ? h('span.ctx-key', it.shortcut) : null,
    );
    if (!it.disabled) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        closeMenu();
        it.action?.();
      });
    }
    el.append(btn);
  }
  document.body.append(el);
  // limita ao viewport
  const r = el.getBoundingClientRect();
  const left = Math.max(6, Math.min(x, window.innerWidth - r.width - 6));
  const top = Math.max(6, Math.min(y, window.innerHeight - r.height - 6));
  el.style.left = Math.round(left) + 'px';
  el.style.top = Math.round(top) + 'px';
  menuEl = el;
  requestAnimationFrame(() => el.classList.add('open'));
  setTimeout(() => {
    if (!menuEl) return;
    document.addEventListener('pointerdown', onDocDown, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('resize', closeMenu);
    cleanup = () => {
      document.removeEventListener('pointerdown', onDocDown, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('resize', closeMenu);
    };
  }, 0);
}
