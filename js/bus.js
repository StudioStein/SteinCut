// Pub/sub minimalista — evita dependências circulares entre módulos.
const subs = new Map();

export function on(ev, fn) {
  let set = subs.get(ev);
  if (!set) subs.set(ev, (set = new Set()));
  set.add(fn);
  return () => set.delete(fn);
}

export function off(ev, fn) {
  const set = subs.get(ev);
  if (set) set.delete(fn);
}

export function emit(ev, data) {
  const set = subs.get(ev);
  if (!set) return;
  for (const fn of [...set]) {
    try { fn(data); } catch (e) { console.error('[bus]', ev, e); }
  }
}
