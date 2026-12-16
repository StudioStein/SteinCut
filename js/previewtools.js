/**
 * Controles de edição no preview: caixa de seleção com alças de
 * redimensionamento/rotação, snaps (frame e outros elementos) e abas de
 * máscara (elemento / máscara / mascarado).
 */
import { S, snapshot, touch, clipById, scopeClips } from './state.js';
import { h, clamp } from './util.js';
import { on } from './bus.js';
import { clipBBox } from './render.js';
import { transformAt, hasKeys, setKey, maskAt } from './keyframes.js';

let overlay = null;
let boxEl = null;
let maskEl = null;
let tabsEl = null;
let guideX = null;
let guideY = null;
let refreshFn = () => { };
let cv = null;
let stageInner = null;
let maskMode = 'masked'; // 'element' | 'mask' | 'masked'
let modeClipId = null;

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];

/** Retângulo da máscara em coordenadas de projeto. */
function maskRectOf(m) {
  const p = S.project;
  return { x: (m.x || 0) * p.width, y: (m.y || 0) * p.height, w: (m.w ?? 1) * p.width, h: (m.h ?? 1) * p.height };
}

/** Interseção de dois retângulos (ou null se não se cruzam). */
function intersect(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 - x0 < 1 || y1 - y0 < 1) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function initPreviewTools(refresh) {
  refreshFn = refresh || refreshFn;
  cv = document.getElementById('preview');
  stageInner = document.getElementById('stageInner');
  if (!cv || !stageInner) return;

  overlay = h('div.pv-overlay');
  tabsEl = h('div.pv-tabs', { hidden: true },
    ...[['element', 'Elemento'], ['mask', 'Máscara'], ['masked', 'Mascarado']].map(([m, label]) =>
      h('button.pv-tab', { type: 'button', 'data-m': m }, label)));
  tabsEl.addEventListener('pointerdown', (e) => e.stopPropagation());
  tabsEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b) return;
    maskMode = b.dataset.m;
    applyMaskMode();
    draw();
    refreshFn();
  });

  boxEl = h('div.pv-box', { hidden: true },
    ...HANDLES.map((d) => h('span.pv-h', { 'data-h': d })),
    h('span.pv-rot', { title: 'Rotação (arraste)' }));
  maskEl = h('div.pv-mask', { hidden: true },
    ...HANDLES.map((d) => h('span.pv-mh', { 'data-mh': d })));
  guideX = h('div.pv-guide.v', { hidden: true });
  guideY = h('div.pv-guide.hz', { hidden: true });

  overlay.append(tabsEl, boxEl, maskEl, guideX, guideY);
  stageInner.append(overlay);

  for (const el of boxEl.querySelectorAll('.pv-h')) {
    el.addEventListener('pointerdown', (e) => startDrag('resize', el.dataset.h, e));
  }
  boxEl.querySelector('.pv-rot').addEventListener('pointerdown', (e) => startDrag('rotate', '', e));
  for (const el of maskEl.querySelectorAll('.pv-mh')) {
    el.addEventListener('pointerdown', (e) => startDrag('mask', el.dataset.mh, e));
  }
  maskEl.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.pv-mh')) return;
    startDrag('maskmove', '', e);
  });

  new ResizeObserver(layout).observe(cv);
  window.addEventListener('resize', layout);
  on('selection', draw);
  on('time', draw);
  on('project', draw);
  layout();
  draw();
}

/** Reposiciona o overlay sobre o canvas. */
function layout() {
  if (!overlay || !cv) return;
  const r = cv.getBoundingClientRect();
  const sr = stageInner.getBoundingClientRect();
  overlay.style.left = (r.left - sr.left) + 'px';
  overlay.style.top = (r.top - sr.top) + 'px';
  overlay.style.width = r.width + 'px';
  overlay.style.height = r.height + 'px';
  draw();
}

const overlayRect = () => overlay.getBoundingClientRect();
const scaleK = () => {
  const w = overlay?.clientWidth || 1;
  return S.project ? w / S.project.width : 1;
};
const projX = (clientX) => (clientX - overlayRect().left) / scaleK();
const projY = (clientY) => (clientY - overlayRect().top) / scaleK();

function selClip() {
  const list = selClips();
  return list.length === 1 ? list[0] : null;
}

/** Todos os clipes selecionados que se desenham no preview. */
function selClips() {
  return S.sel.map(clipById).filter((c) => c && c.type !== 'audio' && c.type !== 'filter');
}

/** Caixa que envolve todas as caixas. */
function unionBox(boxes) {
  const list = boxes.filter(Boolean);
  if (!list.length) return null;
  const x0 = Math.min(...list.map((b) => b.x));
  const y0 = Math.min(...list.map((b) => b.y));
  const x1 = Math.max(...list.map((b) => b.x + b.w));
  const y1 = Math.max(...list.map((b) => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Reseta as abas quando muda o clipe selecionado. */
function syncMode(clip) {
  if (clip?.id !== modeClipId) {
    modeClipId = clip?.id || null;
    maskMode = 'masked';
  }
}

function applyMaskMode() {
  const clip = selClip();
  S.maskPreviewHide = clip?.mask?.on && maskMode === 'element' ? clip.id : null;
  for (const b of tabsEl.querySelectorAll('.pv-tab')) b.classList.toggle('on', b.dataset.m === maskMode);
}

export function refreshOverlay() {
  draw();
}

/** Reposiciona o overlay (chamar quando o canvas muda de tamanho ou lugar). */
export function relayoutPreviewTools() {
  layout();
}

/** Estado das abas de máscara (modo atual e clipe dono). */
export function maskEditState() {
  return { mode: maskMode, clipId: modeClipId };
}

export function clearSnapGuides() {
  if (guideX) guideX.hidden = true;
  if (guideY) guideY.hidden = true;
}

export function showSnapGuides(xs = [], ys = []) {
  const k = scaleK();
  if (guideX) {
    guideX.hidden = !xs.length;
    if (xs.length) guideX.style.left = xs[0] * k + 'px';
  }
  if (guideY) {
    guideY.hidden = !ys.length;
    if (ys.length) guideY.style.top = ys[0] * k + 'px';
  }
}

/* ------------------------------- snaps ------------------------------- */
/** Linhas de referência: bordas/centro do frame e de outros clipes visíveis. */
function snapTargets(exclude) {
  const p = S.project;
  const ex = exclude instanceof Set ? exclude : new Set(exclude ? [exclude] : []);
  const xs = [0, p.width / 2, p.width];
  const ys = [0, p.height / 2, p.height];
  for (const c of scopeClips()) {
    if (ex.has(c.id) || c.type === 'audio' || c.type === 'filter') continue;
    if (S.time < c.start || S.time >= c.start + c.dur) continue;
    const b = clipBBox(c);
    if (!b) continue;
    xs.push(b.x, b.x + b.w / 2, b.x + b.w);
    ys.push(b.y, b.y + b.h / 2, b.y + b.h);
  }
  return { xs, ys };
}

function bestSnap(edges, targets, th) {
  let best = null;
  for (const e of edges) {
    for (const t of targets) {
      const d = t - e;
      if (Math.abs(d) <= th && (!best || Math.abs(d) < Math.abs(best.d))) best = { d, t };
    }
  }
  return best;
}

/** Ajusta uma caixa em movimento às referências e mostra as guias. */
export function snapMoveBox(bb, excludeId) {
  if (!bb || !S.project) return { dx: 0, dy: 0 };
  const { xs, ys } = snapTargets(excludeId);
  const th = 8 / scaleK();
  const sx = bestSnap([bb.x, bb.x + bb.w / 2, bb.x + bb.w], xs, th);
  const sy = bestSnap([bb.y, bb.y + bb.h / 2, bb.y + bb.h], ys, th);
  showSnapGuides(sx ? [sx.t] : [], sy ? [sy.t] : []);
  return { dx: sx?.d || 0, dy: sy?.d || 0 };
}

/* ------------------------------ desenho ------------------------------ */
function draw() {
  if (!overlay || !S.project) return;
  const clips = selClips();
  const single = clips.length === 1 ? clips[0] : null;
  syncMode(single);
  if (!clips.length) {
    boxEl.hidden = true;
    maskEl.hidden = true;
    tabsEl.hidden = true;
    S.maskPreviewHide = null;
    clearSnapGuides();
    return;
  }
  const bb = unionBox(clips.map(clipBBox));
  if (!bb) { boxEl.hidden = true; maskEl.hidden = true; tabsEl.hidden = true; return; }
  const hasMask = !!single?.mask?.on;
  // na aba Mascarado a caixa é a interseção do elemento com a máscara
  const geom = hasMask && maskMode === 'masked' ? intersect(bb, maskRectOf(single.mask)) : bb;
  if (!geom) {
    boxEl.hidden = true;
    maskEl.hidden = true;
    tabsEl.hidden = !hasMask;
    return;
  }
  const k = scaleK();
  boxEl.hidden = false;
  boxEl.style.left = geom.x * k + 'px';
  boxEl.style.top = geom.y * k + 'px';
  boxEl.style.width = Math.max(2, geom.w * k) + 'px';
  boxEl.style.height = Math.max(2, geom.h * k) + 'px';

  tabsEl.hidden = !hasMask;
  if (hasMask) {
    applyMaskMode();
    // abas ancoradas na caixa: acima quando cabe, senão logo abaixo do topo
    const ovW = overlay.clientWidth || 1;
    const boxLeft = geom.x * k;
    const boxTop = geom.y * k;
    const tw = tabsEl.offsetWidth || 190;
    const left = clamp(boxLeft, 2, Math.max(2, ovW - tw - 4));
    const top = boxTop >= 30 ? boxTop - 27 : boxTop + 2;
    tabsEl.style.left = left + 'px';
    tabsEl.style.top = Math.max(2, top) + 'px';
  }

  maskEl.hidden = !(hasMask && maskMode === 'mask');
  if (!maskEl.hidden) {
    const m = maskAt(single, clamp(S.time - single.start, 0, single.dur));
    maskEl.style.left = m.x * S.project.width * k + 'px';
    maskEl.style.top = m.y * S.project.height * k + 'px';
    maskEl.style.width = Math.max(4, m.w * S.project.width * k) + 'px';
    maskEl.style.height = Math.max(4, m.h * S.project.height * k) + 'px';
  }
}

/* ------------------------------ interação ------------------------------ */
function startDrag(kind, dir, e) {
  const clips = selClips();
  if (!clips.length) return;
  e.preventDefault();
  e.stopPropagation();
  const trs = clips.map((c) => ({ ...transformAt(c, clamp(S.time - c.start, 0, c.dur)) }));
  const bbs = clips.map(clipBBox);
  const gb = unionBox(bbs);
  if (!gb) return;
  const single = clips.length === 1 ? clips[0] : null;
  const m0 = single ? JSON.parse(JSON.stringify(single.mask || {})) : null;
  const maskedSel = kind === 'resize' && single?.mask?.on && maskMode === 'masked';
  const ib0 = maskedSel ? intersect(bbs[0], maskRectOf(m0)) : null;
  const ang0 = kind === 'rotate' ? pointerAngle(gb, e) : 0;
  snapshot();
  const x0 = e.clientX, y0 = e.clientY;
  let changed = false;
  const move = (ev) => {
    const k = scaleK();
    const dx = (ev.clientX - x0) / k;
    const dy = (ev.clientY - y0) / k;
    if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) > 2) changed = true;
    if (kind === 'rotate') doRotate(clips, trs, bbs, gb, ev, ang0);
    else if (kind === 'resize') {
      if (maskedSel && ib0) doMaskedResize(single, trs[0], m0, bbs[0], ib0, dir, dx, dy, ev);
      else doResize(clips, trs, bbs, gb, dir, dx, dy, ev);
    }
    else if (kind === 'mask' && single) doMaskResize(single, m0, dir, dx, dy);
    else if (kind === 'maskmove' && single) doMaskMove(single, m0, dx, dy);
    refreshFn();
    draw();
  };
  const up = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    clearSnapGuides();
    if (changed) touch('edit');
    else S.history.pop();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

function doResize(clips, trs, bbs, gb, dir, dx, dy, ev) {
  let x0 = gb.x, y0 = gb.y, x1 = gb.x + gb.w, y1 = gb.y + gb.h;
  if (dir.includes('w')) x0 += dx;
  if (dir.includes('e')) x1 += dx;
  if (dir.includes('n')) y0 += dy;
  if (dir.includes('s')) y1 += dy;
  if (x1 - x0 < 12 || y1 - y0 < 12) return;

  const { xs, ys } = snapTargets(new Set(clips.map((c) => c.id)));
  const th = 8 / scaleK();
  const gx = [], gy = [];
  if (dir.includes('w')) { const sn = bestSnap([x0], xs, th); if (sn) { x0 = sn.t; gx.push(sn.t); } }
  if (dir.includes('e')) { const sn = bestSnap([x1], xs, th); if (sn) { x1 = sn.t; gx.push(sn.t); } }
  if (dir.includes('n')) { const sn = bestSnap([y0], ys, th); if (sn) { y0 = sn.t; gy.push(sn.t); } }
  if (dir.includes('s')) { const sn = bestSnap([y1], ys, th); if (sn) { y1 = sn.t; gy.push(sn.t); } }
  showSnapGuides(gx, gy);

  if (dir.length === 2 && ev.shiftKey) {
    const ar = gb.w / gb.h;
    let w = x1 - x0, hh = y1 - y0;
    if (w / hh > ar) w = hh * ar; else hh = w / ar;
    if (dir.includes('w')) x0 = x1 - w; else x1 = x0 + w;
    if (dir.includes('n')) y0 = y1 - hh; else y1 = y0 + hh;
  }
  const rx = (x1 - x0) / gb.w;
  const ry = (y1 - y0) / gb.h;
  // âncora: borda oposta à alça arrastada
  const ax = dir.includes('w') ? gb.x + gb.w : gb.x;
  const ay = dir.includes('n') ? gb.y + gb.h : gb.y;
  clips.forEach((clip, i) => {
    const tr0 = trs[i], bb = bbs[i];
    if (!bb) return;
    const cx = bb.x + bb.w / 2, cy = bb.y + bb.h / 2;
    const ncx = ax + (cx - ax) * rx;
    const ncy = ay + (cy - ay) * ry;
    const nx = Math.round((tr0.x || 0) + (ncx - cx));
    const ny = Math.round((tr0.y || 0) + (ncy - cy));
    clip.transform.x = nx;
    clip.transform.y = ny;
    clip.transform.sx = (tr0.sx ?? 1) * rx;
    clip.transform.sy = (tr0.sy ?? 1) * ry;
    const local = clamp(S.time - clip.start, 0, clip.dur);
    if (hasKeys(clip, 'transform.x')) setKey(clip, 'transform.x', local, nx);
    if (hasKeys(clip, 'transform.y')) setKey(clip, 'transform.y', local, ny);
  });
}

/** Redimensiona elemento e máscara juntos, a partir da interseção (aba Mascarado). */
function doMaskedResize(clip, tr0, m0, bb0, ib, dir, dx, dy, ev) {
  const p = S.project;
  let x0 = ib.x, y0 = ib.y, x1 = ib.x + ib.w, y1 = ib.y + ib.h;
  if (dir.includes('w')) x0 += dx;
  if (dir.includes('e')) x1 += dx;
  if (dir.includes('n')) y0 += dy;
  if (dir.includes('s')) y1 += dy;
  if (x1 - x0 < 12 || y1 - y0 < 12) return;

  const { xs, ys } = snapTargets(clip.id);
  const th = 8 / scaleK();
  const gx = [], gy = [];
  if (dir.includes('w')) { const sn = bestSnap([x0], xs, th); if (sn) { x0 = sn.t; gx.push(sn.t); } }
  if (dir.includes('e')) { const sn = bestSnap([x1], xs, th); if (sn) { x1 = sn.t; gx.push(sn.t); } }
  if (dir.includes('n')) { const sn = bestSnap([y0], ys, th); if (sn) { y0 = sn.t; gy.push(sn.t); } }
  if (dir.includes('s')) { const sn = bestSnap([y1], ys, th); if (sn) { y1 = sn.t; gy.push(sn.t); } }
  showSnapGuides(gx, gy);

  if (dir.length === 2 && ev.shiftKey) {
    const ar = ib.w / ib.h;
    let w = x1 - x0, hh = y1 - y0;
    if (w / hh > ar) w = hh * ar; else hh = w / ar;
    if (dir.includes('w')) x0 = x1 - w; else x1 = x0 + w;
    if (dir.includes('n')) y0 = y1 - hh; else y1 = y0 + hh;
  }

  const rx = (x1 - x0) / ib.w;
  const ry = (y1 - y0) / ib.h;
  // âncora: borda oposta à alça arrastada
  const ax = dir.includes('w') ? ib.x + ib.w : ib.x;
  const ay = dir.includes('n') ? ib.y + ib.h : ib.y;

  // elemento: escala em torno do centro e translada para manter a âncora
  const ecx = bb0.x + bb0.w / 2, ecy = bb0.y + bb0.h / 2;
  const nx = Math.round((tr0.x || 0) + (ax - ecx) * (1 - rx));
  const ny = Math.round((tr0.y || 0) + (ay - ecy) * (1 - ry));
  clip.transform.x = nx;
  clip.transform.y = ny;
  clip.transform.sx = (tr0.sx ?? 1) * rx;
  clip.transform.sy = (tr0.sy ?? 1) * ry;

  // máscara: escala em torno da mesma âncora
  const mx0 = m0.x * p.width, mx1 = (m0.x + m0.w) * p.width;
  const my0 = m0.y * p.height, my1 = (m0.y + m0.h) * p.height;
  const nmx0 = ax + (mx0 - ax) * rx, nmx1 = ax + (mx1 - ax) * rx;
  const nmy0 = ay + (my0 - ay) * ry, nmy1 = ay + (my1 - ay) * ry;
  clip.mask.x = clamp(Math.min(nmx0, nmx1), 0, p.width) / p.width;
  clip.mask.y = clamp(Math.min(nmy0, nmy1), 0, p.height) / p.height;
  clip.mask.w = Math.max(0.01, Math.abs(nmx1 - nmx0) / p.width);
  clip.mask.h = Math.max(0.01, Math.abs(nmy1 - nmy0) / p.height);

  const local = clamp(S.time - clip.start, 0, clip.dur);
  if (hasKeys(clip, 'transform.x')) setKey(clip, 'transform.x', local, nx);
  if (hasKeys(clip, 'transform.y')) setKey(clip, 'transform.y', local, ny);
}

function pointerAngle(gb, ev) {
  const C = { x: gb.x + gb.w / 2, y: gb.y + gb.h / 2 };
  return (Math.atan2(projY(ev.clientY) - C.y, projX(ev.clientX) - C.x) * 180) / Math.PI + 90;
}

function doRotate(clips, trs, bbs, gb, ev, ang0) {
  const C = { x: gb.x + gb.w / 2, y: gb.y + gb.h / 2 };
  let ang = pointerAngle(gb, ev);
  const sn = Math.round(ang / 15) * 15;
  if (Math.abs(ang - sn) < 4) ang = sn;
  if (ev.shiftKey) ang = Math.round(ang);
  const delta = ang - ang0;
  if (!delta) return;
  const rad = (delta * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  clips.forEach((clip, i) => {
    const tr0 = trs[i], bb = bbs[i];
    if (!bb) return;
    const cx = bb.x + bb.w / 2, cy = bb.y + bb.h / 2;
    const ncx = C.x + (cx - C.x) * cos - (cy - C.y) * sin;
    const ncy = C.y + (cx - C.x) * sin + (cy - C.y) * cos;
    const nx = Math.round((tr0.x || 0) + (ncx - cx));
    const ny = Math.round((tr0.y || 0) + (ncy - cy));
    let nr = ((tr0.rot || 0) + delta) % 360;
    if (nr > 180) nr -= 360;
    if (nr < -180) nr += 360;
    clip.transform.x = nx;
    clip.transform.y = ny;
    clip.transform.rot = Math.round(nr * 10) / 10;
    const local = clamp(S.time - clip.start, 0, clip.dur);
    if (hasKeys(clip, 'transform.x')) setKey(clip, 'transform.x', local, nx);
    if (hasKeys(clip, 'transform.y')) setKey(clip, 'transform.y', local, ny);
    if (hasKeys(clip, 'transform.rot')) setKey(clip, 'transform.rot', local, clip.transform.rot);
  });
}

/** Grava a máscara (base) e o keyframe no playhead, se o atributo estiver animado. */
function setMask(clip, patch) {
  const local = clamp(S.time - clip.start, 0, clip.dur);
  for (const [k, v] of Object.entries(patch)) {
    clip.mask[k] = v;
    const path = 'mask.' + k;
    if (hasKeys(clip, path)) setKey(clip, path, local, v);
  }
}

function doMaskResize(clip, m0, dir, dx, dy) {
  const p = S.project;
  let x0 = m0.x * p.width, y0 = m0.y * p.height;
  let x1 = (m0.x + m0.w) * p.width, y1 = (m0.y + m0.h) * p.height;
  if (dir.includes('w')) x0 += dx;
  if (dir.includes('e')) x1 += dx;
  if (dir.includes('n')) y0 += dy;
  if (dir.includes('s')) y1 += dy;
  const { xs, ys } = snapTargets(clip.id);
  const th = 8 / scaleK();
  const gx = [], gy = [];
  if (dir.includes('w')) { const sn = bestSnap([x0], xs, th); if (sn) { x0 = sn.t; gx.push(sn.t); } }
  if (dir.includes('e')) { const sn = bestSnap([x1], xs, th); if (sn) { x1 = sn.t; gx.push(sn.t); } }
  if (dir.includes('n')) { const sn = bestSnap([y0], ys, th); if (sn) { y0 = sn.t; gy.push(sn.t); } }
  if (dir.includes('s')) { const sn = bestSnap([y1], ys, th); if (sn) { y1 = sn.t; gy.push(sn.t); } }
  showSnapGuides(gx, gy);
  x0 = clamp(x0, 0, p.width); x1 = clamp(x1, 0, p.width);
  y0 = clamp(y0, 0, p.height); y1 = clamp(y1, 0, p.height);
  if (x1 - x0 < 8 || y1 - y0 < 8) return;
  setMask(clip, {
    x: x0 / p.width,
    y: y0 / p.height,
    w: (x1 - x0) / p.width,
    h: (y1 - y0) / p.height,
  });
}

function doMaskMove(clip, m0, dx, dy) {
  const p = S.project;
  const w = m0.w * p.width, hgt = m0.h * p.height;
  const x = clamp(m0.x * p.width + dx, 0, p.width - w);
  const y = clamp(m0.y * p.height + dy, 0, p.height - hgt);
  setMask(clip, { x: x / p.width, y: y / p.height });
}
