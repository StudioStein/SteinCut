/**
 * Keyframes por clipe.
 *
 * clip.keys = {
 *   'transform.x': [{ t, v, e }],   // t em segundos locais do clipe
 *   'transform.opacity': [...],
 *   'audio.volume': [...],
 * }
 *
 * `e` é a suavização usada do keyframe até o próximo
 * (linear, easeIn, easeOut, easeInOut, hold).
 */
import { clamp } from './util.js';
import { S } from './state.js';

export const KEY_PATHS = [
  'transform.x', 'transform.y', 'transform.scale', 'transform.rot', 'transform.opacity', 'audio.volume',
  'mask.x', 'mask.y', 'mask.w', 'mask.h', 'mask.radius', 'mask.feather',
];
export const TRANSFORM_PATHS = ['transform.x', 'transform.y', 'transform.scale', 'transform.rot', 'transform.opacity'];
export const MASK_PATHS = ['mask.x', 'mask.y', 'mask.w', 'mask.h', 'mask.radius', 'mask.feather'];

export const KEY_LABELS = {
  'transform.x': 'Posição X',
  'transform.y': 'Posição Y',
  'transform.scale': 'Escala',
  'transform.rot': 'Rotação',
  'transform.opacity': 'Opacidade',
  'audio.volume': 'Volume',
  'mask.x': 'Máscara X',
  'mask.y': 'Máscara Y',
  'mask.w': 'Máscara largura',
  'mask.h': 'Máscara altura',
  'mask.radius': 'Máscara cantos',
  'mask.feather': 'Máscara suavidade',
};

export const EASES = [
  { value: 'linear', label: 'Linear' },
  { value: 'easeIn', label: 'Ease in' },
  { value: 'easeOut', label: 'Ease out' },
  { value: 'easeInOut', label: 'Smooth' },
  { value: 'hold', label: 'Segurar (hold)' },
];

/** Pontos de controle dos presets (CSS cubic-bezier). */
export const EASE_PRESETS = {
  linear: [0, 0, 1, 1],
  easeIn: [0.42, 0, 1, 1],
  easeOut: [0, 0, 0.58, 1],
  easeInOut: [0.42, 0, 0.58, 1],
  hold: [0, 0, 1, 1],
};

/** Control points efetivos de um keyframe (bezier customizado ou preset). */
export function easeControls(key) {
  if (Array.isArray(key?.cb) && key.cb.length === 4) return key.cb;
  return EASE_PRESETS[key?.e] || EASE_PRESETS.linear;
}

const bezX = (t, x1, x2) => 3 * x1 * t * (1 - t) ** 2 + 3 * x2 * t * t * (1 - t) + t ** 3;
const bezY = (t, y1, y2) => 3 * y1 * t * (1 - t) ** 2 + 3 * y2 * t * t * (1 - t) + t ** 3;

/** Curva cubic-bezier(x1,y1,x2,y2) avaliada em x = p (como no CSS). */
export function cubicBezier(p, x1, y1, x2, y2) {
  p = clamp(p, 0, 1);
  let lo = 0, hi = 1, t = p;
  for (let i = 0; i < 24; i++) {
    const x = bezX(t, x1, x2);
    if (Math.abs(x - p) < 1e-5) break;
    if (x < p) lo = t; else hi = t;
    t = (lo + hi) / 2;
  }
  return clamp(bezY(t, y1, y2), -2, 3);
}

export function easeP(ease, p, cb) {
  p = clamp(p, 0, 1);
  switch (ease) {
    case 'easeIn': return p * p;
    case 'easeOut': return 1 - (1 - p) * (1 - p);
    case 'easeInOut': return p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p);
    case 'hold': return p >= 1 ? 1 : 0;
    case 'bezier': {
      const [x1, y1, x2, y2] = Array.isArray(cb) && cb.length === 4 ? cb : EASE_PRESETS.easeInOut;
      return cubicBezier(p, x1, y1, x2, y2);
    }
    default: return p;
  }
}

export const keysOf = (clip, path) => (clip?.keys?.[path] || []);
export const hasKeys = (clip, path) => keysOf(clip, path).length > 0;
export const anyKeys = (clip) => Object.values(clip?.keys || {}).some((a) => a && a.length);

/** Tolerância para considerar que o playhead está "em cima" de um keyframe. */
export const keyTol = () => Math.max(0.012, 0.5 / (S?.project?.fps || 30));

export function keyIndexAt(clip, path, local, tol = keyTol()) {
  const arr = keysOf(clip, path);
  for (let i = 0; i < arr.length; i++) if (Math.abs(arr[i].t - local) <= tol) return i;
  return -1;
}

/** Valor animado de `path` em `local`; usa `base` quando não há keyframes. */
export function valueAt(clip, path, local, base) {
  const ks = clip?.keys?.[path];
  if (!ks || !ks.length) return base;
  if (local <= ks[0].t) return ks[0].v;
  const last = ks[ks.length - 1];
  if (local >= last.t) return last.v;
  for (let i = 1; i < ks.length; i++) {
    if (local <= ks[i].t) {
      const a = ks[i - 1], b = ks[i];
      const span = Math.max(1e-6, b.t - a.t);
      const p = easeP(a.e, (local - a.t) / span, a.cb);
      return a.v + (b.v - a.v) * p;
    }
  }
  return last.v;
}

/** Transform efetivo do clipe no tempo local (com keyframes aplicados). */
export function transformAt(clip, local) {
  const tr = clip.transform;
  if (!clip?.keys) return tr;
  let out = null;
  for (const p of ['x', 'y', 'scale', 'rot', 'opacity']) {
    const path = 'transform.' + p;
    if (!clip.keys[path]?.length) continue;
    out ||= { ...tr };
    out[p] = valueAt(clip, path, local, tr[p]);
  }
  return out || tr;
}

/** Volume efetivo do clipe no tempo local. */
export function volumeAt(clip, local) {
  const base = clip?.audio?.volume ?? 1;
  return clip?.keys?.['audio.volume']?.length ? valueAt(clip, 'audio.volume', local, base) : base;
}

/** Máscara efetiva do clipe no tempo local (com keyframes aplicados). */
export function maskAt(clip, local) {
  const m = clip?.mask;
  if (!m) return m;
  let out = null;
  for (const p of ['x', 'y', 'w', 'h', 'radius', 'feather']) {
    const path = 'mask.' + p;
    if (!clip.keys?.[path]?.length) continue;
    out ||= { ...m };
    out[p] = valueAt(clip, path, local, m[p]);
  }
  return out || m;
}

/** Cria ou atualiza um keyframe exatamente em `local`. */
export function setKey(clip, path, local, value, ease = 'linear') {
  clip.keys ||= {};
  const arr = clip.keys[path] || (clip.keys[path] = []);
  const tol = keyTol();
  const i = arr.findIndex((k) => Math.abs(k.t - local) <= tol);
  const t = Math.round(Math.max(0, local) * 1000) / 1000;
  if (i >= 0) {
    arr[i].v = value;
    arr[i].t = t;
    if (ease) arr[i].e = ease;
  } else {
    arr.push({ t, v: value, e: ease || 'linear' });
    arr.sort((a, b) => a.t - b.t);
  }
  return arr;
}

export function removeKeyAt(clip, path, local, tol = keyTol()) {
  const arr = keysOf(clip, path);
  const next = arr.filter((k) => Math.abs(k.t - local) > tol);
  if (next.length) clip.keys[path] = next;
  else delete clip.keys[path];
  return next.length;
}

/** Remove um keyframe específico (referência). */
export function removeKey(clip, path, key) {
  const arr = keysOf(clip, path);
  const next = arr.filter((k) => k !== key);
  if (next.length) clip.keys[path] = next;
  else delete clip.keys[path];
}

/** Todos os keyframes (de todas as propriedades) próximos de `local`. */
export function keysAt(clip, local, tol = keyTol()) {
  const out = [];
  for (const [path, arr] of Object.entries(clip?.keys || {})) {
    for (const key of arr || []) if (Math.abs(key.t - local) <= tol) out.push({ path, key });
  }
  return out;
}

/** Tempos distintos de keyframes, ordenados. */
export function allKeyTimes(clip) {
  const set = new Set();
  for (const arr of Object.values(clip?.keys || {})) {
    for (const k of arr || []) set.add(Math.round(k.t * 1000) / 1000);
  }
  return [...set].sort((a, b) => a - b);
}

/** Keyframe mais próximo na direção `dir` (-1 anterior, 1 próximo). */
export function nearestKeyTime(clip, local, dir = 1) {
  const times = allKeyTimes(clip);
  if (dir >= 0) return times.find((t) => t > local + 0.001) ?? null;
  for (let i = times.length - 1; i >= 0; i--) if (times[i] < local - 0.001) return times[i];
  return null;
}

/** Desloca todos os keyframes (usado ao aparar a borda esquerda). */
export function shiftKeys(clip, delta) {
  for (const arr of Object.values(clip?.keys || {})) {
    for (const k of arr || []) k.t = Math.round((k.t + delta) * 1000) / 1000;
  }
}

/** Escala os tempos dos keyframes (usado ao mudar a velocidade). */
export function scaleKeyTimes(clip, factor) {
  for (const arr of Object.values(clip?.keys || {})) {
    for (const k of arr || []) k.t = Math.round(k.t * factor * 1000) / 1000;
  }
}
