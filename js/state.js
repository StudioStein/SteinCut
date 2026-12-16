import { uid, clamp } from './util.js';
import { emit } from './bus.js';
import { saveProjectRow, getActiveId, loadProjectRow, listProjects } from './db.js';
import { assets } from './media.js';
import { Session } from './session.js';

export const S = {
  project: null,
  sel: [],            // ids de clipes selecionados
  selTrack: null,     // camada ativa
  selTracks: [],      // camadas selecionadas (para excluir/agrupar)
  scope: [],          // pilha de clipes compostos abertos para edição
  time: 0,
  playing: false,
  pps: 55,            // pixels por segundo
  snap: true,
  history: [],
  future: [],
  version: 0,
  dirty: false,
  previewMax: 720,
  loop: false,
  maskPreviewHide: null, // id do clipe cuja máscara fica oculta na prévia (edição)
};

export const DEFAULT_TRANSFORM = () => ({
  x: 0, y: 0, scale: 1, sx: 1, sy: 1, rot: 0, opacity: 1, blend: 'normal', mirrorX: false, mirrorY: false,
});
export const DEFAULT_ADJUST = () => ({
  brightness: 1, contrast: 1, saturate: 1, hue: 0, blur: 0, sepia: 0, gray: 0, invert: 0,
  exposure: 0, tone: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
  temperature: 0, tint: 0, vibrance: 0, saturation: 0,
  sharpen: 0, clarity: 0, noise: 0, fade: 0, vignette: 0,
});
export const DEFAULT_AUDIO = () => ({ volume: 1, fadeIn: 0, fadeOut: 0, muted: false });
export const DEFAULT_ANIM = () => ({ fadeIn: 0, fadeOut: 0, zoomIn: 0, zoomOut: 0, zoomFull: 0 });

export function newProject(opts = {}) {
  const id = opts.id || 'p_' + uid();
  return {
    version: 1,
    id,
    name: opts.name || 'Novo projeto',
    width: opts.width || 1920,
    height: opts.height || 1080,
    fps: opts.fps || 30,
    bg: opts.bg || '#000000',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    tracks: [newTrack('Camada 1')],
    clips: [],
  };
}

export function newTrack(name = 'Camada', type = 'layer') {
  return {
    id: 't_' + uid(), name, type,
    blend: 'normal', opacity: 1, volume: 1,
    hidden: false, muted: false, locked: false,
    filterMode: 'below',
    groupId: null, collapsed: false,
  };
}

export function newClip(type, trackId, start, duration, extra = {}) {
  const base = {
    id: 'c_' + uid(),
    type, trackId,
    name: type,
    start: Math.max(0, start || 0),
    dur: Math.max(0.05, duration || 5),
    assetId: null,
    trimIn: 0,
    speed: 1,
    reverse: false,
    linkedId: null,
    transform: DEFAULT_TRANSFORM(),
    adjust: DEFAULT_ADJUST(),
    mask: { on: false, shape: 'rect', x: 0.08, y: 0.08, w: 0.84, h: 0.84, invert: false, feather: 0, radius: 0 },
    crop: { on: false, x: 0, y: 0, w: 1, h: 1 },
    audio: DEFAULT_AUDIO(),
    anim: DEFAULT_ANIM(),
    shake: { x: 0, y: 0, speed: 6, blur: 0 },
    trans: { in: null, out: null },
    keys: {},
  };
  return Object.assign(base, extra);
}

/* ------------------------------ helpers ------------------------------ */
/** Fim real do conteúdo (sem o mínimo de 5s usado na timeline). */
export const contentDuration = () =>
  Math.max(0, ...(S.project?.clips || []).map((c) => c.start + c.dur), 0);

/** Duração exibida/rolável na timeline (mínimo de 5s). */
export const projectDuration = () => Math.max(5, contentDuration());

/* ------------------------------- escopo ------------------------------- */
/**
 * Edição dentro de um composto: S.scope guarda a pilha de clipes abertos.
 * A timeline e o inspetor enxergam as camadas/clipes do composto aberto,
 * enquanto render, áudio e exportação continuam usando o projeto inteiro.
 */
export function scopeChain() {
  const out = [];
  let list = S.project?.clips || [];
  for (const id of S.scope || []) {
    const c = list.find((x) => x.id === id);
    if (!c?.sub) break;
    out.push(c);
    list = c.sub.clips || [];
  }
  if (out.length !== (S.scope || []).length) S.scope = out.map((c) => c.id);
  return out;
}
export const scopeCompound = () => scopeChain().pop() || null;
export const scopeTracks = () => scopeCompound()?.sub?.tracks || S.project?.tracks || [];
export const scopeClips = () => scopeCompound()?.sub?.clips || S.project?.clips || [];

/** Substitui o conteúdo das listas do escopo mantendo o mesmo array. */
export function setScopeTracks(next) {
  const list = scopeTracks();
  list.splice(0, list.length, ...next);
  return list;
}
export function setScopeClips(next) {
  const list = scopeClips();
  list.splice(0, list.length, ...next);
  return list;
}

/** Abre um composto para edição (a timeline passa a mostrar só o conteúdo dele). */
export function enterCompound(id) {
  const c = clipById(id);
  if (!isCompound(c)) return false;
  S.scope.push(c.id);
  S.sel = [];
  S.selTracks = [];
  S.selTrack = null;
  emit('scope');
  return true;
}

/** Volta para o nível `depth` (0 = projeto inteiro). */
export function setScopeDepth(depth) {
  const d = Math.round(clamp(depth, 0, S.scope.length));
  if (d === S.scope.length) return false;
  S.scope.length = d;
  const parent = scopeCompound();
  S.sel = parent ? [parent.id] : [];
  S.selTracks = [];
  S.selTrack = parent?.trackId || null;
  emit('scope');
  return true;
}
export const exitCompound = () => setScopeDepth(S.scope.length - 1);

export function clipById(id) {
  if (!id) return null;
  const chain = scopeChain();
  for (let i = chain.length - 1; i >= 0; i--) {
    const c = chain[i].sub?.clips?.find((x) => x.id === id);
    if (c) return c;
  }
  return S.project?.clips.find((c) => c.id === id) || null;
}

export function trackById(id) {
  if (!id) return null;
  const chain = scopeChain();
  for (let i = chain.length - 1; i >= 0; i--) {
    const t = chain[i].sub?.tracks?.find((x) => x.id === id);
    if (t) return t;
  }
  return S.project?.tracks.find((t) => t.id === id) || null;
}

/** Grupo de camadas ao qual a camada pertence (ou null). */
export function groupOf(track) {
  const gid = track?.groupId;
  if (!gid || !S.project) return null;
  const chain = scopeChain();
  for (let i = chain.length - 1; i >= 0; i--) {
    const g = chain[i].sub?.tracks?.find((t) => t.id === gid && t.type === 'group');
    if (g) return g;
  }
  return S.project.tracks.find((t) => t.id === gid && t.type === 'group') || null;
}

/** Estados efetivos considerando o grupo (usado por render, áudio e trava). */
export function trackHidden(track) {
  return !!(track?.hidden || groupOf(track)?.hidden);
}
export function trackMuted(track) {
  const g = groupOf(track);
  return !!(track?.muted || g?.muted);
}
export function trackLocked(track) {
  return !!(track?.locked || groupOf(track)?.locked);
}
export function trackOpacity(track) {
  return (track?.opacity ?? 1) * (groupOf(track)?.opacity ?? 1);
}
export function trackVolume(track) {
  return (track?.volume ?? 1) * (groupOf(track)?.volume ?? 1);
}

/** Estado efetivo de uma camada dentro de uma lista (grupos locais, inclusive dentro de compostos). */
export function effectiveTrack(track, tracks) {
  const g = track?.groupId ? (tracks || []).find((t) => t.id === track.groupId && t.type === 'group') : null;
  const g2 = g?.groupId ? (tracks || []).find((t) => t.id === g.groupId && t.type === 'group') : null;
  return {
    ...track,
    hidden: !!(track?.hidden || g?.hidden || g2?.hidden),
    muted: !!(track?.muted || g?.muted || g2?.muted),
    opacity: (track?.opacity ?? 1) * (g?.opacity ?? 1) * (g2?.opacity ?? 1),
    volume: (track?.volume ?? 1) * (g?.volume ?? 1) * (g2?.volume ?? 1),
    groupId: null,
  };
}

export function clipsOf(trackId) {
  const chain = scopeChain();
  for (let i = chain.length - 1; i >= 0; i--) {
    const sub = chain[i].sub;
    if (sub?.tracks?.some((t) => t.id === trackId)) {
      return sub.clips.filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
    }
  }
  return (S.project?.clips || []).filter((c) => c.trackId === trackId).sort((a, b) => a.start - b.start);
}

export function clipsAtT(trackId, t) {
  return clipsOf(trackId).filter((c) => t >= c.start - 1e-6 && t < c.start + c.dur - 1e-6);
}

/* --------------------------- crossfade --------------------------- */
export const XFADE_CURVES = [
  { value: 'smooth', label: 'Suave (in + out)' },
  { value: 'out', label: 'Easy Out' },
  { value: 'in', label: 'Easy In' },
  { value: 'linear', label: 'Linear' },
];

/** Curva do crossfade em p (0..1). */
export function xfadeCurve(curve, p) {
  p = clamp(p, 0, 1);
  switch (curve) {
    case 'in': return p * p;
    case 'out': return 1 - (1 - p) * (1 - p);
    case 'linear': return p;
    default: return p < 0.5 ? 2 * p * p : 1 - 2 * (1 - p) * (1 - p);
  }
}

/**
 * Multiplicador do crossfade automático do clipe no instante absoluto t.
 * Overlap com o clipe anterior = fade in; com o próximo = fade out.
 * `siblings` é a lista ordenada de clipes da mesma camada (opcional).
 */
export function crossfadeMul(clip, t, siblings = null) {
  if (!clip) return 1;
  const list = siblings || clipsOf(clip.trackId);
  const i = list.findIndex((c) => c.id === clip.id);
  if (i < 0) return 1;
  let mul = 1;
  const prev = list[i - 1], next = list[i + 1];
  if (prev && prev.start + prev.dur > clip.start + 0.001 && t >= clip.start) {
    const o0 = clip.start, o1 = Math.min(prev.start + prev.dur, clip.start + clip.dur);
    mul *= xfadeCurve(clip.xfade || 'smooth', (t - o0) / Math.max(1e-6, o1 - o0));
  }
  if (next && next.start < clip.start + clip.dur - 0.001 && t >= next.start) {
    const o0 = next.start, o1 = Math.min(clip.start + clip.dur, next.start + next.dur);
    mul *= 1 - xfadeCurve(next.xfade || 'smooth', (t - o0) / Math.max(1e-6, o1 - o0));
  }
  return mul;
}

export function selectedClips() {
  return S.sel.map(clipById).filter(Boolean);
}

export function select(ids, trackId = null) {
  S.sel = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
  S.selTracks = [];
  if (trackId) S.selTrack = trackId;
  else if (S.sel.length) S.selTrack = clipById(S.sel[0])?.trackId || S.selTrack;
  emit('selection');
}

/** Seleciona uma ou várias camadas (e limpa clipes). */
export function selectTracks(ids, primary = null) {
  const valid = [...new Set(Array.isArray(ids) ? ids : [ids])].filter((id) => trackById(id));
  if (!valid.length) { clearSelection(); return; }
  S.selTracks = valid;
  S.sel = [];
  S.selTrack = primary || valid[0];
  emit('selection');
}

export function clearSelection() {
  S.sel = [];
  S.selTracks = [];
  emit('selection');
}

/* ------------------------------ histórico ------------------------------ */
export function snapshot() {
  if (!S.project) return;
  S.history.push(JSON.stringify(S.project));
  if (S.history.length > 100) S.history.shift();
  S.future.length = 0;
}

export function undo() {
  if (!S.history.length || !S.project) return false;
  S.future.push(JSON.stringify(S.project));
  S.project = JSON.parse(S.history.pop());
  S.sel = S.sel.filter((id) => clipById(id));
  touch('restore');
  emit('history');
  emit('selection');
  return true;
}

export function redo() {
  if (!S.future.length) return false;
  S.history.push(JSON.stringify(S.project));
  S.project = JSON.parse(S.future.pop());
  S.sel = S.sel.filter((id) => clipById(id));
  touch('restore');
  emit('history');
  emit('selection');
  return true;
}

export const canUndo = () => S.history.length > 0;
export const canRedo = () => S.future.length > 0;

/* ------------------------------ mutações ------------------------------ */
let saveTimer = null;
export function touch(reason = 'edit') {
  S.dirty = true;
  S.version++;
  S.project.updatedAt = Date.now();
  emit('project', reason);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      saveProjectRow(S.project);
      S.dirty = false;
      emit('saved');
    } catch (e) { console.warn(e); }
  }, 700);
}

export function mutate(label, fn) {
  snapshot();
  fn();
  touch(label);
}

export function addTrack(opts = {}) {
  const t = newTrack(opts.name || `Camada ${scopeTracks().length + 1}`, opts.type || 'layer');
  if (opts.type === 'filter') { t.name = opts.name || 'Filtro'; }
  if (opts.at != null) scopeTracks().splice(opts.at, 0, t);
  else scopeTracks().unshift(t);
  return t;
}

export function removeTrack(trackId) {
  setScopeTracks(scopeTracks().filter((t) => t.id !== trackId));
  setScopeClips(scopeClips().filter((c) => c.trackId !== trackId));
}

/** Camadas filhas de um grupo. */
export function childrenOf(groupId) {
  return S.project?.tracks.filter((t) => t.groupId === groupId) || [];
}

/**
 * Exclui camadas (e seus clipes). Grupos levam as camadas filhas junto.
 * Mantém pelo menos uma camada de vídeo no projeto.
 */
export function deleteTracks(ids) {
  const drop = new Set();
  for (const id of ids) {
    const t = trackById(id);
    if (!t) continue;
    drop.add(id);
    if (t.type === 'group') for (const c of childrenOf(id)) drop.add(c.id);
  }
  if (!drop.size) return 0;
  const clipIds = new Set(scopeClips().filter((c) => drop.has(c.trackId)).map((c) => c.id));
  setScopeTracks(scopeTracks().filter((t) => !drop.has(t.id)));
  setScopeClips(scopeClips().filter((c) => !clipIds.has(c.id)));
  S.selTracks = S.selTracks.filter((id) => !drop.has(id));
  S.sel = S.sel.filter((id) => !clipIds.has(id));
  if (!scopeTracks().some((t) => t.type === 'layer')) {
    const t = newTrack('Camada 1');
    scopeTracks().push(t);
    if (!S.selTrack) S.selTrack = t.id;
  }
  if (drop.has(S.selTrack)) {
    S.selTrack = scopeTracks().find((t) => t.type === 'layer' && !t.groupId)?.id
      || scopeTracks()[0]?.id || null;
  }
  touch('track-remove');
  emit('selection');
  return drop.size;
}

/** Duplica uma camada com todos os clipes (ids novos). */
export function duplicateTrack(trackId) {
  const src = trackById(trackId);
  if (!src || src.type === 'group') return null;
  const copy = JSON.parse(JSON.stringify(src));
  copy.id = 't_' + uid();
  copy.name = src.name + ' cópia';
  copy.groupId = src.groupId || null;
  const at = scopeTracks().indexOf(src);
  scopeTracks().splice(at, 0, copy);
  const clips = scopeClips().filter((c) => c.trackId === src.id);
  const map = new Map();
  for (const c of clips) {
    const cp = JSON.parse(JSON.stringify(c));
    cp.id = 'c_' + uid();
    cp.trackId = copy.id;
    cp.linkedId = null;
    map.set(c.id, cp.id);
    scopeClips().push(cp);
  }
  // restaura os pares de áudio/vídeo entre as cópias
  for (let i = 0; i < clips.length; i++) {
    const oldLink = clips[i].linkedId;
    if (oldLink && map.has(oldLink)) {
      const cp = scopeClips()[scopeClips().length - clips.length + i];
      cp.linkedId = map.get(oldLink);
    }
  }
  touch('track');
  return copy;
}

/** Cria um grupo e coloca as camadas selecionadas dentro dele. */
export function groupTracks(ids) {
  const tracks = [...new Set(ids)].map(trackById).filter((t) => t && t.type === 'layer');
  if (!tracks.length) return null;
  const g = newTrack(`Grupo ${scopeTracks().filter((t) => t.type === 'group').length + 1}`, 'group');
  const at = Math.min(...tracks.map((t) => scopeTracks().indexOf(t)));
  const rest = scopeTracks().filter((t) => !tracks.includes(t));
  const insertAt = Math.max(0, Math.min(at, rest.length));
  rest.splice(insertAt, 0, g, ...tracks);
  setScopeTracks(rest);
  for (const t of tracks) t.groupId = g.id;
  return g;
}

/** Desfaz grupos (remove a linha do grupo, mantém as camadas). */
export function ungroupTracks(ids) {
  const groups = new Set();
  for (const id of ids) {
    const t = trackById(id);
    if (!t) continue;
    if (t.type === 'group') groups.add(t.id);
    else if (t.groupId) groups.add(t.groupId);
  }
  if (!groups.size) return 0;
  for (const t of scopeTracks()) if (groups.has(t.groupId)) t.groupId = null;
  setScopeTracks(scopeTracks().filter((t) => !groups.has(t.id)));
  return groups.size;
}

/** Bloco de uma camada: o grupo leva as filhas junto. */
function trackBlock(track) {
  if (!track) return [];
  return track.type === 'group' ? [track, ...childrenOf(track.id)] : [track];
}

/** Recalcula o grupo de uma camada pela linha imediatamente acima. */
function normalizeMembership(list, track) {
  if (!track || track.type === 'group') return;
  const i = list.indexOf(track);
  const prev = list[i - 1];
  track.groupId = prev && (prev.type === 'group' || prev.groupId)
    ? (prev.type === 'group' ? prev.id : prev.groupId)
    : null;
}

/**
 * Move uma camada (ou grupo com as filhas) para antes/depois de outra.
 * Devolve false quando o movimento não muda nada.
 */
export function reorderTrack(trackId, targetId, after = false) {
  const list = scopeTracks();
  const src = trackById(trackId);
  const target = trackById(targetId);
  if (!src || !target || src === target) return false;
  const block = trackBlock(src);
  if (block.includes(target)) return false;
  if (src.type === 'group' && target.groupId) return false;
  const rest = list.filter((t) => !block.includes(t));
  let at = rest.indexOf(target);
  if (at < 0) return false;
  if (after) at += 1;
  rest.splice(at, 0, ...block);
  if (rest.every((t, i) => t === list[i])) return false;
  if (src.type === 'group') src.groupId = null;
  else normalizeMembership(rest, src);
  setScopeTracks(rest);
  return true;
}

/** Move uma camada uma posição para cima (-1) ou para baixo (+1). */
export function moveTrackOrder(trackId, dir) {
  const list = scopeTracks();
  const t = trackById(trackId);
  if (!t) return false;
  const block = trackBlock(t);
  const first = list.indexOf(t);
  const last = first + block.length - 1;
  if (dir < 0) {
    if (first <= 0) return false;
    return reorderTrack(trackId, list[first - 1].id, false);
  }
  if (last >= list.length - 1) return false;
  return reorderTrack(trackId, list[last + 1].id, true);
}

/** Liga/desliga uma propriedade em todas as camadas indicadas. */
export function toggleTrackProp(ids, prop) {
  const tracks = [...new Set(ids)].map(trackById).filter(Boolean);
  if (!tracks.length) return;
  const v = !tracks.every((t) => t[prop]);
  for (const t of tracks) t[prop] = v;
}

/* --------------------------- copiar / colar --------------------------- */
let clipboard = null;

export const hasClipboard = () => !!clipboard?.length;

export function copySelection() {
  const cs = selectedClips();
  if (!cs.length) return 0;
  clipboard = JSON.parse(JSON.stringify(cs));
  return cs.length;
}

export function cutSelection() {
  const n = copySelection();
  if (n) deleteAnySelection();
  return n;
}

/** Cola os clipes copiados com o início mais cedo em `at`. */
export function pasteClipboard(at = 0) {
  if (!clipboard?.length) return [];
  snapshot();
  const data = JSON.parse(JSON.stringify(clipboard));
  const idMap = new Map();
  const base = Math.min(...data.map((c) => c.start));
  for (const c of data) {
    const old = c.id;
    const oldStart = c.start;
    c.id = 'c_' + uid();
    c.start = Math.max(0, Math.round((at + (c.start - base)) * 1000) / 1000);
    shiftCompoundContent(c, c.start - oldStart);
    idMap.set(old, c.id);
  }
  for (const c of data) {
    c.linkedId = c.linkedId && idMap.has(c.linkedId) ? idMap.get(c.linkedId) : null;
  }
  const trackMap = new Map();
  const trackFor = (oldId) => {
    if (trackMap.has(oldId)) return trackMap.get(oldId);
    let t = scopeTracks().find((x) => x.id === oldId);
    if (!t || t.type !== 'layer' || trackLocked(t)) {
      t = addTrack({ name: `Camada ${scopeTracks().filter((x) => x.type === 'layer').length + 1}` });
    }
    trackMap.set(oldId, t);
    return t;
  };
  for (const c of data) c.trackId = trackFor(c.trackId).id;
  scopeClips().push(...data);
  select(data.map((c) => c.id));
  touch('paste');
  return data;
}

/** Duplica os clipes selecionados logo depois deles. */
export function duplicateSelection() {
  const cs = selectedClips();
  if (!cs.length) return [];
  snapshot();
  const idMap = new Map();
  const copies = [];
  for (const c of cs) {
    const copy = JSON.parse(JSON.stringify(c));
    copy.id = 'c_' + uid();
    copy.start = Math.round((c.start + c.dur) * 1000) / 1000;
    shiftCompoundContent(copy, c.dur);
    copy.linkedId = null;
    idMap.set(c.id, copy.id);
    copies.push(copy);
    scopeClips().push(copy);
  }
  for (let i = 0; i < cs.length; i++) {
    const link = cs[i].linkedId;
    if (link && idMap.has(link)) copies[i].linkedId = idMap.get(link);
  }
  select(copies.map((c) => c.id));
  touch('duplicate');
  return copies;
}

/** Exclui o que estiver selecionado: camadas ou clipes. */
export function deleteAnySelection() {
  if (S.selTracks.length) {
    snapshot();
    if (deleteTracks(S.selTracks) > 0) return true;
    S.history.pop();
    return false;
  }
  return deleteSelection();
}

export function selectAllClips() {
  const ids = scopeClips()
    .filter((c) => {
      const t = trackById(c.trackId);
      return t && !trackLocked(t) && t.type !== 'group';
    })
    .map((c) => c.id);
  if (ids.length) select(ids);
  return ids.length;
}

export const clipEnd = (c) => c.start + c.dur;

export const VISUAL_TYPES = new Set(['video', 'image', 'text', 'compound']);
export const isCompound = (c) => c?.type === 'compound';

/** Desloca os keyframes de um clipe em `delta` segundos locais. */
function shiftClipKeys(clip, delta) {
  if (!clip?.keys) return;
  for (const arr of Object.values(clip.keys)) {
    for (const k of arr || []) k.t = Math.round((k.t + delta) * 1000) / 1000;
  }
}

/** Desloca todo o conteúdo de um composto (mover/colar/duplicar). */
export function shiftCompoundContent(clip, delta) {
  if (!delta || !clip?.sub?.clips) return;
  for (const ch of clip.sub.clips) ch.start = Math.round((ch.start + delta) * 1000) / 1000;
}

/**
 * Transforma os clipes selecionados num único clipe composto.
 * Tudo entra junto (vídeo, texto, áudio, filtros); os tempos internos são
 * absolutos, então mover o composto desloca o conteúdo e aparar só recorta.
 */
export function makeCompound(ids) {
  const all = (ids || []).map(clipById).filter(Boolean);
  const packable = all.filter((c) => !trackLocked(trackById(c.trackId)));
  if (packable.length < 2) return null;
  snapshot();
  const minStart = Math.min(...packable.map((c) => c.start));
  const maxEnd = Math.max(...packable.map((c) => c.start + c.dur));

  // camadas envolvidas, de cima para baixo, com os estados efetivos congelados
  const usedTracks = scopeTracks().filter((t) => packable.some((c) => c.trackId === t.id));
  const subTracks = usedTracks.map((t, i) => ({
    id: 'st_' + uid(),
    name: t.name,
    type: t.type,
    order: i,
    filterMode: t.filterMode || 'below',
    blend: t.blend || 'normal',
    opacity: trackOpacity(t),
    volume: trackVolume(t),
    hidden: trackHidden(t),
    muted: trackMuted(t),
  }));
  const trackIdMap = new Map(usedTracks.map((t, i) => [t.id, subTracks[i].id]));

  const children = packable.map((c) => {
    const copy = JSON.parse(JSON.stringify(c));
    copy.trackId = trackIdMap.get(c.trackId);
    copy.linkedId = null;
    return copy;
  });

  const host = usedTracks.find((t) => t.type !== 'filter') || usedTracks[0];
  if (!host) { S.history.pop(); return null; }
  const comp = newClip('compound', host.id, minStart, maxEnd - minStart, {
    name: 'Composto',
    sub: { tracks: subTracks, clips: children },
  });
  const removed = new Set(packable.map((c) => c.id));
  setScopeClips(scopeClips().filter((c) => !removed.has(c.id)));
  scopeClips().push(comp);
  select([comp.id], host.id);
  touch('compound');
  return { clip: comp, skipped: all.length - packable.length };
}

/**
 * Desfaz um composto: devolve os clipes às camadas, recortados pela
 * janela visível do composto.
 */
export function decomposeCompound(c) {
  if (!isCompound(c)) return 0;
  snapshot();
  const sub = c.sub || { tracks: [], clips: [] };
  const c0 = c.start, c1 = c.start + c.dur;
  const visible = [];
  for (const ch of sub.clips || []) {
    const a = Math.max(c0, ch.start);
    const b = Math.min(c1, ch.start + ch.dur);
    if (b - a >= 0.02) visible.push({ ch, a, b });
  }
  if (!visible.length) { S.history.pop(); return 0; }
  const used = new Set(visible.map((v) => v.ch.trackId));
  const hostIdx = scopeTracks().findIndex((t) => t.id === c.trackId);
  const trackMap = new Map();
  const newTracks = [];
  for (const st of [...(sub.tracks || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))) {
    if (!used.has(st.id)) continue;
    const t = newTrack(st.name || 'Camada', st.type === 'filter' ? 'filter' : 'layer');
    if (st.type === 'filter') t.filterMode = st.filterMode || 'below';
    t.opacity = st.opacity ?? 1;
    t.volume = st.volume ?? 1;
    t.hidden = !!st.hidden;
    t.muted = !!st.muted;
    newTracks.push(t);
    trackMap.set(st.id, t.id);
  }
  const at = hostIdx >= 0 ? hostIdx + 1 : scopeTracks().length;
  scopeTracks().splice(at, 0, ...newTracks);

  const out = [];
  for (const { ch, a, b } of visible) {
    const tid = trackMap.get(ch.trackId);
    if (!tid) continue;
    const copy = JSON.parse(JSON.stringify(ch));
    copy.id = 'c_' + uid();
    copy.trackId = tid;
    const cut = a - ch.start;
    if (cut > 0) {
      copy.trimIn = Math.round(((copy.trimIn || 0) + cut * (copy.speed || 1)) * 1000) / 1000;
      shiftClipKeys(copy, -cut);
    }
    copy.start = Math.round(a * 1000) / 1000;
    copy.dur = Math.round((b - a) * 1000) / 1000;
    out.push(copy);
  }
  setScopeClips(scopeClips().filter((x) => x.id !== c.id));
  scopeClips().push(...out);
  select(out.map((x) => x.id));
  touch('uncompound');
  return out.length;
}

export function sourceDuration(clip) {
  const a = clip.assetId ? assets.get(clip.assetId) : null;
  return a ? a.duration : 0;
}

/** Duração máxima possível do clipe a partir do trimIn. */
export function maxDurFor(clip) {
  const a = clip.assetId ? assets.get(clip.assetId) : null;
  if (!a || !a.duration) return 1e9;
  return Math.max(0.1, (a.duration - clip.trimIn) / (clip.speed || 1));
}

/* --------------------------- novos clipes --------------------------- */
export function addClipToTrack(trackId, clip) {  const t = trackById(trackId);
  if (!t) return null;
  clip.trackId = trackId;
  scopeClips().push(clip);
  touch('add');
  return clip;
}

export function removeClip(id, { keepLinked = false } = {}) {
  const c = clipById(id);
  if (!c) return;
  let ids = [id];
  if (!keepLinked && c.linkedId) ids.push(c.linkedId);
  setScopeClips(scopeClips().filter((x) => !ids.includes(x.id)));
  S.sel = S.sel.filter((x) => !ids.includes(x));
  touch('remove');
}

export function deleteSelection() {
  if (!S.sel.length) return false;
  snapshot();
  const ids = new Set();
  for (const c of selectedClips()) { ids.add(c.id); if (c.linkedId) ids.add(c.linkedId); }
  setScopeClips(scopeClips().filter((c) => !ids.has(c.id)));
  S.sel = [];
  touch('delete');
  emit('selection');
  return true;
}

/* ------------------------- separar áudio ------------------------- */
export function splitAudioClip(clip) {
  if (!clip || !clip.assetId) return null;
  const asset = assets.get(clip.assetId);
  if (!asset) return null;
  snapshot();
  clip.audio = clip.audio || DEFAULT_AUDIO();
  clip.audio.muted = true;
  const idx = scopeTracks().findIndex((t) => t.id === clip.trackId);
  const at = idx >= 0 ? idx + 1 : scopeTracks().length;
  const track = addTrack({ name: 'Áudio', type: 'layer', at });
  const ac = newClip('audio', track.id, clip.start, clip.dur, {
    name: (clip.name || 'clipe') + ' · áudio',
    assetId: clip.assetId,
    trimIn: clip.trimIn || 0,
    speed: clip.speed || 1,
    reverse: !!clip.reverse,
  });
  ac.audio.volume = clip.audio.volume || 1;
  ac.linkedId = clip.id;
  clip.linkedId = ac.id;
  scopeClips().push(ac);
  touch('split-audio');
  return ac;
}

/* ---------------------- redimensionar projeto ---------------------- */
export function resizeProject(newW, newH, mode = 'scale', anchor = 'center') {
  const p = S.project;
  const ow = p.width, oh = p.height;
  snapshot();
  const rx = newW / ow, ry = newH / oh;
  const r = mode === 'stretch' ? null : Math.min(rx, ry);
  for (const c of p.clips) {
    const tr = c.transform;
    if (mode === 'stretch') {
      tr.x *= rx; tr.y *= ry;
      tr.scale *= (rx + ry) / 2;
    } else if (mode === 'scale') {
      tr.x *= r; tr.y *= r; tr.scale *= r;
    } else if (mode === 'anchor') {
      // reancora o conteúdo mantendo a posição relativa ao ponto escolhido
      const dx = (newW - ow) / 2, dy = (newH - oh) / 2;
      const sign = (a) => (a === 'left' ? -1 : a === 'right' ? 1 : 0);
      const signY = (a) => (a === 'top' ? -1 : a === 'bottom' ? 1 : 0);
      tr.x += sign(anchor) * dx;
      tr.y += signY(anchor) * dy;
    }
  }
  p.width = newW; p.height = newH;
  touch('resize');
}

/* --------------------------- boot / load --------------------------- */
export function setProject(p) {
  S.project = p;
  Session.projectId = p?.id || null;
  S.sel = [];
  S.time = 0;
  S.history = [];
  S.future = [];
  S.version++;
  emit('project', 'load');
  emit('selection');
}

export function loadLastProject() {
  const id = getActiveId();
  const rows = listProjects();
  let p = id ? loadProjectRow(id) : null;
  if (!p && rows.length) p = loadProjectRow(rows[0].id);
  if (!p) p = newProject();
  migrate(p);
  setProject(p);
  return p;
}

export function migrate(p) {
  p.tracks ||= [newTrack('Camada 1')];
  p.clips ||= [];
  const fixTracks = (tracks) => {
    for (const t of tracks) {
      t.blend ||= 'normal'; t.opacity ??= 1; t.volume ??= 1;
      t.type ||= 'layer'; t.filterMode ||= 'below';
      t.groupId ||= null; t.collapsed = !!t.collapsed;
    }
  };
  const fixClips = (clips) => {
    for (const c of clips) {
      c.transform = Object.assign(DEFAULT_TRANSFORM(), c.transform);
      c.adjust = Object.assign(DEFAULT_ADJUST(), c.adjust);
      // ajustes antigos (estilo CSS) viram os novos controles tonais
      const ad = c.adjust;
      if (ad.brightness !== 1 || ad.contrast !== 1 || ad.saturate !== 1 || ad.hue) {
        ad.exposure += Math.log2(Math.max(0.05, ad.brightness ?? 1));
        ad.tone += (ad.contrast ?? 1) - 1;
        ad.saturation += (ad.saturate ?? 1) - 1;
        ad.temperature += (ad.hue || 0) / 180;
        ad.brightness = 1;
        ad.contrast = 1;
        ad.saturate = 1;
        ad.hue = 0;
      }
      c.audio = Object.assign(DEFAULT_AUDIO(), c.audio);
      c.anim = Object.assign(DEFAULT_ANIM(), c.anim);
      c.shake = Object.assign({ x: 0, y: 0, speed: 6, blur: 0 }, c.shake);
      c.trans ||= { in: null, out: null };
      c.keys ||= {};
      c.speed ||= 1;
      c.mask = Object.assign({ on: false, shape: 'rect', x: 0.08, y: 0.08, w: 0.84, h: 0.84, invert: false, feather: 0, radius: 0 }, c.mask);
      c.crop ||= { on: false, x: 0, y: 0, w: 1, h: 1 };
      if (c.sub) {
        c.sub.tracks ||= [];
        c.sub.clips ||= [];
        fixTracks(c.sub.tracks);
        fixClips(c.sub.clips);
      }
    }
  };
  fixTracks(p.tracks);
  fixClips(p.clips);
  return p;
}
