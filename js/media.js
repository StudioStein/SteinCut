import { uid, clamp } from './util.js';
import { putMedia, allMedia, delMedia, patchMediaMeta, getMediaRow, getMediaByProject, saveProjectRow, deleteMediaOfProject, loadProjectRow } from './db.js';
import { emit } from './bus.js';
import { Session } from './session.js';

/** id -> {id, name, kind, url, duration, width, height, peaks?, thumb?, wave?} */
export const assets = new Map();

const els = new Map(); // clipId -> {el, kind, assetId, gain, lastUsed}
let decodeCtx = null;
const AC = window.AudioContext || window.webkitAudioContext;

const getDecodeCtx = () => (decodeCtx ||= new AC());

export function assetOf(clip) {
  return clip && clip.assetId ? assets.get(clip.assetId) : null;
}

/* ------------------------------ import ------------------------------ */
export function kindOf(file) {
  const t = file.type || '';
  if (t.startsWith('video')) return 'video';
  if (t.startsWith('audio')) return 'audio';
  if (t.startsWith('image')) return 'image';
  const n = (file.name || '').toLowerCase();
  if (/\.(mp4|mov|webm|mkv|m4v|avi)$/.test(n)) return 'video';
  if (/\.(mp3|wav|ogg|m4a|aac|flac)$/.test(n)) return 'audio';
  if (/\.(png|jpe?g|webp|gif|avif|bmp)$/.test(n)) return 'image';
  return null;
}

function probe(url, kind) {
  return new Promise((res) => {
    if (kind === 'image') {
      const i = new Image();
      i.onload = () => res({ duration: 0, width: i.naturalWidth, height: i.naturalHeight });
      i.onerror = () => res({ duration: 0, width: 0, height: 0 });
      i.src = url;
      return;
    }
    const el = document.createElement(kind === 'audio' ? 'audio' : 'video');
    el.preload = 'metadata';
    const done = (d) => res({ duration: Number.isFinite(el.duration) ? el.duration : d || 0, width: el.videoWidth || 0, height: el.videoHeight || 0 });
    el.onloadedmetadata = () => done();
    el.onerror = () => done(0);
    el.src = url;
    setTimeout(() => done(0), 8000);
  });
}

/* ------------------------- waveform progressiva ------------------------- */
const WAVE_FPS = 60;        // 1 pico por frame de vídeo (60 fps)
const WAVE_MAX = 65000;     // limite de largura do canvas no Chrome
const WAVE_BATCH = 100;     // frames preenchidos por iteração
const WAVE_GENERIC = 100;   // primeira visão, distribuída pelo áudio inteiro

/** Picos de um intervalo contíguo de buckets (visão genérica). */
function peaksRange(ab, res, out, start = 0, end = res) {
  const ch = ab.numberOfChannels, len = ab.length;
  const step = len / res;
  // limita a leitura por bucket para áudios longos continuarem baratos
  const stride = Math.max(1, Math.floor(step / 192));
  for (let c = 0; c < ch; c++) {
    const d = ab.getChannelData(c);
    for (let i = start; i < end; i++) {
      const s = Math.floor(i * step);
      const e = Math.min(len, Math.max(s + 1, Math.floor((i + 1) * step)));
      let peak = 0;
      for (let j = s; j < e; j += stride) {
        const v = d[j] < 0 ? -d[j] : d[j];
        if (v > peak) peak = v;
      }
      if (peak > out[i]) out[i] = peak;
    }
  }
}

/** 100 buckets espalhados pelo áudio inteiro: fase k de um total de lotes. */
function peaksStrided(ab, res, out, phase, total) {
  const ch = ab.numberOfChannels, len = ab.length;
  const step = len / res;
  const stride = Math.max(1, Math.floor(step / 192));
  for (let c = 0; c < ch; c++) {
    const d = ab.getChannelData(c);
    for (let i = phase; i < res; i += total) {
      const s = Math.floor(i * step);
      const e = Math.min(len, Math.max(s + 1, Math.floor((i + 1) * step)));
      let peak = 0;
      for (let j = s; j < e; j += stride) {
        const v = d[j] < 0 ? -d[j] : d[j];
        if (v > peak) peak = v;
      }
      out[i] = peak;
    }
  }
}

function persistWave(asset, done) {
  // não regrava o blob: só o meta com os picos numéricos + thumbnail
  patchMediaMeta(asset.id, {
    peaks: asset.peaksB64 || null,
    thumbWave: asset.thumbWave || null,
    wave: done ? null : undefined,
    waveDone: done,
    waveTarget: asset.waveTarget,
    waveVer: 3,
    duration: asset.duration,
  }).catch(() => { });
}

/** Picos quantizados (0–255) → base64 compacto. */
function encodePeaks(q) {
  let s = '';
  for (let i = 0; i < q.length; i += 0x8000) s += String.fromCharCode.apply(null, q.subarray(i, i + 0x8000));
  return btoa(s);
}
function decodePeaks(b64) {
  try {
    const s = atob(b64);
    const q = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) q[i] = s.charCodeAt(i);
    return q;
  } catch { return null; }
}
function quantize(peaks) {
  const q = new Uint8Array(peaks.length);
  for (let i = 0; i < peaks.length; i++) q[i] = Math.max(0, Math.min(255, Math.round(peaks[i] * 255)));
  return q;
}

/** Decodifica uma vez e vai refinando a onda em lotes de 100 frames. */
async function buildWave(asset, blob) {
  if (!asset || !blob) return;
  let ab;
  try {
    const buf = await blob.arrayBuffer();
    const decoded = getDecodeCtx().decodeAudioData(buf.slice(0));
    // não deixa a fila de ondas travar para sempre num arquivo problemático
    ab = await Promise.race([
      decoded,
      new Promise((_, rej) => setTimeout(() => rej(new Error('decode timeout')), 30000)),
    ]);
  } catch (e) {
    // vídeo sem trilha de áudio cai aqui; não é erro.
    if (asset.kind === 'audio') console.warn('não consegui decodificar o áudio de', asset.name, e?.message || e);
    return;
  }
  if (!assets.has(asset.id)) return;
  const dur = ab.duration || asset.duration || 0;
  if (!dur) return;
  if (!asset.duration) asset.duration = dur;

  const target = Math.max(WAVE_BATCH, Math.min(WAVE_MAX, Math.ceil(dur * WAVE_FPS)));
  const generic = new Float32Array(Math.min(WAVE_GENERIC, target));
  peaksRange(ab, generic.length, generic);
  // começa com a visão genérica espalhada pelo clipe inteiro
  const peaks = new Float32Array(target);
  for (let i = 0; i < target; i++) {
    peaks[i] = generic[Math.min(generic.length - 1, Math.floor((i * generic.length) / target))];
  }
  asset.waveTarget = target;
  asset.waveProgress = 0;
  asset.waveDone = false;
  asset.peaks = quantize(peaks);
  asset.peaksB64 = encodePeaks(asset.peaks);
  asset.thumbWave = waveDataURL(peaks, 256);
  asset.waveRev = (asset.waveRev || 0) + 1;
  emit('wave', asset);
  persistWave(asset, false);
  await new Promise((r) => setTimeout(r, 0));

  // ordem dos lotes: cada um preenche 100 frames espalhados pelo áudio inteiro
  const batches = Math.ceil(target / WAVE_BATCH);
  for (let k = 0; k < batches; k++) {
    if (!assets.has(asset.id)) return;
    peaksStrided(ab, target, peaks, k, batches);
    asset.waveProgress = (k + 1) / batches;
    asset.waveDone = k === batches - 1;
    asset.peaks = quantize(peaks);
    asset.waveRev = (asset.waveRev || 0) + 1;
    emit('wave', asset);
    if (asset.waveDone) {
      asset.peaksB64 = encodePeaks(asset.peaks);
      asset.thumbWave = waveDataURL(peaks, 256);
      persistWave(asset, true);
      break;
    }
    await new Promise((r) => setTimeout(r, 16));
  }
}

let waveQueue = Promise.resolve();
function startWave(asset, blob) {
  if (!asset || !blob) return;
  // serializa: vários imports não competem pelo mesmo CPU
  waveQueue = waveQueue.then(() => buildWave(asset, blob)).catch(() => { });
}

/** Desenha a onda em resolução nativa: 1 pixel por frame (sem limite de 2048 px). */
const WAVE_IMG_MAX = WAVE_MAX;

export function waveDataURL(peaks, w = peaks.length, h = 96) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.min(WAVE_IMG_MAX, Math.round(w)));
  c.height = h;
  const x = c.getContext('2d');
  x.clearRect(0, 0, c.width, h);
  const mid = h / 2;
  x.fillStyle = 'rgba(181,242,75,.55)';
  const n = peaks.length;
  let top = 0.0001;
  for (let i = 0; i < n; i++) { const v = peaks[i]; if (v > top) top = v; }
  if (c.width === n) {
    // caminho rápido: 1 coluna por ponto, sem agregação
    for (let i = 0; i < n; i++) {
      const amp = Math.max(1, (peaks[i] / top) * (mid - 2.5));
      x.fillRect(i, mid - amp, 1, amp * 2);
    }
  } else {
    // agrega os picos na largura da imagem (máx. preserva transientes)
    const bw = c.width / n;
    for (let px = 0; px < c.width; px++) {
      const s = Math.floor(px / bw);
      const e = Math.max(s + 1, Math.min(n, Math.floor((px + 1) / bw)));
      let v = 0;
      for (let i = s; i < e; i++) { if (peaks[i] > v) v = peaks[i]; }
      const amp = Math.max(1, (v / top) * (mid - 2.5));
      x.fillRect(px, mid - amp, 1, amp * 2);
    }
  }
  return c.toDataURL();
}

export async function thumbOf(asset) {
  if (asset.kind === 'image') return asset.url;
  if (asset.kind !== 'video' || !asset.url) return null;
  return new Promise((res) => {
    const v = document.createElement('video');
    v.muted = true; v.preload = 'auto'; v.src = asset.url;
    let done = false;
    const fin = (u) => { if (done) return; done = true; res(u); };
    v.onloadeddata = () => {
      try { v.currentTime = Math.min(1, Math.max(0.1, (asset.duration || 2) * 0.2)); } catch { }
    };
    v.onseeked = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 192; c.height = Math.round(192 * ((v.videoHeight || 9) / (v.videoWidth || 16))) || 108;
        c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
        fin(c.toDataURL('image/jpeg', 0.6));
      } catch { fin(null); }
    };
    v.onerror = () => fin(null);
    setTimeout(() => fin(null), 9000);
  });
}

/* ---------------------- frames do filmstrip (timeline) ---------------------- */
const FRAME_Q = 0.05;       // cache em passos de 50 ms
const FRAME_CACHE = 240;    // frames em memória por mídia
const FRAME_SEEKS = 2;      // buscas simultâneas no vídeo
const frameStates = new Map();
let frameSeeks = 0;

function frameState(asset) {
  let st = frameStates.get(asset.id);
  if (st) return st;
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = asset.url;
  st = { asset, v, ready: false, error: false, busy: false, q: [], want: new Set(), map: new Map() };
  v.addEventListener('loadeddata', () => { st.ready = true; pumpFrames(); });
  v.addEventListener('error', () => { st.error = true; st.q.length = 0; });
  frameStates.set(asset.id, st);
  return st;
}

function dropFrames(id) {
  const st = frameStates.get(id);
  if (!st) return;
  st.error = true;
  st.q.length = 0;
  try { st.v.removeAttribute('src'); st.v.load(); } catch { }
  frameStates.delete(id);
}

/** URL do frame em `t` (segundos da mídia) ou null enquanto extrai. */
export function frameURL(asset, t) {
  if (!asset || asset.kind !== 'video' || !asset.url) return null;
  const st = frameState(asset);
  if (st.error) return null;
  const key = Math.max(0, Math.round(t / FRAME_Q));
  const hit = st.map.get(key);
  if (hit) {
    // LRU: reaviva a entrada mais recente
    st.map.delete(key);
    st.map.set(key, hit);
    return hit;
  }
  // durante trim/zoom usa o frame cacheado mais próximo (até 0,4 s) em vez de
  // manter uma imagem de outro trecho; o frame exato entra na fila e substitui
  const near = nearestFrame(st, key, 8);
  if (!st.want.has(key)) {
    st.want.add(key);
    st.q.push(key);
    // limita a fila: frames de partes que o usuário já deixou para trás não
    // podem atrasar o trecho visível (a fila é consumida do fim para o começo)
    while (st.q.length > 240) st.want.delete(st.q.shift());
    pumpFrames();
  }
  return near;
}

/** Frame cacheado mais próximo de `key` (até `steps` × 50 ms). */
function nearestFrame(st, key, steps) {
  for (let d = 1; d <= steps; d++) {
    for (const k of [key - d, key + d]) {
      const url = st.map.get(k);
      if (!url) continue;
      st.map.delete(k);
      st.map.set(k, url);
      return url;
    }
  }
  return null;
}

function pumpFrames() {
  if (frameSeeks >= FRAME_SEEKS) return;
  for (const st of frameStates.values()) {
    if (frameSeeks >= FRAME_SEEKS) break;
    if (!st.ready || st.busy || st.error || !st.q.length) continue;
    seekFrame(st);
  }
}

function seekFrame(st) {
  // LIFO: o trecho visível mais recente tem prioridade sobre seeks antigos
  const key = st.q.pop();
  if (key == null) return;
  st.busy = true;
  frameSeeks++;
  const dur = st.v.duration || st.asset.duration || 0;
  const t = clamp(key * FRAME_Q, 0, Math.max(0, dur - 0.001));
  let done = false;
  let timer = 0;

  const finish = () => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    st.v.onseeked = null;
    st.busy = false;
    frameSeeks--;
    st.want.delete(key);
    pumpFrames();
  };

  const draw = () => {
    try {
      const vw = st.v.videoWidth || 16, vh = st.v.videoHeight || 9;
      const cw = 160;
      const ch = Math.max(56, Math.min(220, Math.round((cw * vh) / vw))) || 90;
      const c = st.c || (st.c = document.createElement('canvas'));
      c.width = cw; c.height = ch;
      const g = c.getContext('2d');
      g.drawImage(st.v, 0, 0, cw, ch);
      const url = c.toDataURL('image/jpeg', 0.55);
      st.map.set(key, url);
      if (st.map.size > FRAME_CACHE) st.map.delete(st.map.keys().next().value);
      st.want.delete(key);
      emit('frames', st.asset.id);
    } catch {
      // vídeo remoto sem CORS ou codec sem frame: desiste desta mídia
      st.error = true;
    }
    finish();
  };

  if (Math.abs(st.v.currentTime - t) < 0.001) { draw(); return; }
  st.v.onseeked = draw;
  timer = setTimeout(finish, 5000);
  try { st.v.currentTime = t; } catch { st.error = true; finish(); }
}

/** Importa File/Blob(s). kindHint permite forçar tipo. */
export async function importFiles(files, kindHint) {
  const out = [];
  for (const file of files) {
    const kind = kindHint || kindOf(file);
    if (!kind) { console.warn('tipo não suportado', file.name); continue; }
    const id = 'm_' + uid();
    const name = file.name || `${kind}-${id.slice(-4)}`;
    const url = URL.createObjectURL(file);
    const meta = await probe(url, kind);
    const asset = { id, name, kind, url, size: file.size, duration: meta.duration || 0, width: meta.width, height: meta.height };
    if (kind === 'image') asset.thumb = url;
    assets.set(id, asset);
    emit('assets');
    try {
      await putMedia({ id, name, type: file.type, projectId: Session.projectId, blob: file, meta: { kind, duration: asset.duration, width: asset.width, height: asset.height } });
    } catch (e) { console.warn('IndexedDB falhou', e); }
    // aparece na timeline já com a onda genérica; o detalhe chega em lotes
    if (kind === 'audio' || kind === 'video') startWave(asset, file);
    out.push(asset);
  }
  emit('assets');
  return out;
}

export async function importFromURL(url, name, kind = 'video') {
  const id = 'm_' + uid();
  let blob = null;
  try {
    const r = await fetch(url, { mode: 'cors' });
    if (r.ok) blob = await r.blob();
  } catch { }
  const finalURL = blob ? URL.createObjectURL(blob) : url;
  const meta = await probe(finalURL, kind);
  const asset = { id, name: name || 'stock', kind, url: finalURL, remote: !blob, size: blob ? blob.size : 0, duration: meta.duration || 0, width: meta.width, height: meta.height };
  if (kind === 'image') asset.thumb = finalURL;
  assets.set(id, asset);
  emit('assets');
  if (blob) {
    try { await putMedia({ id, name, type: blob.type, projectId: Session.projectId, blob, meta: { kind, duration: asset.duration, width: asset.width, height: asset.height } }); } catch { }
    if (kind !== 'image') startWave(asset, blob);
  }
  return asset;
}

function loadAssetRow(r) {
  if (!r?.blob || assets.has(r.id)) return;
  const m = r.meta || {};
  const kind = m.kind || kindOf(r) || 'video';
  const url = URL.createObjectURL(r.blob);
  const peaks = m.peaks ? decodePeaks(m.peaks) : null;
  const asset = {
    id: r.id, name: r.name, kind,
    url, size: r.blob.size,
    duration: m.duration || 0, width: m.width, height: m.height,
    wave: peaks ? null : (m.wave || null), thumbWave: m.thumbWave || null,
    peaks,
    waveDone: m.waveDone ?? !!m.wave,
    waveTarget: m.waveTarget || null, waveProgress: m.waveDone ? 1 : 0,
    thumb: m.thumb || (kind === 'image' ? url : null),
  };
  assets.set(r.id, asset);
  // sem picos válidos (versão antiga ou dado corrompido): refaz em lotes
  if ((kind === 'audio' || kind === 'video') && (!peaks || m.waveDone === false || m.waveVer !== 3)) startWave(asset, r.blob);
}

/** Esvazia a biblioteca em memória (ao trocar de projeto). */
export function resetAssets() {
  for (const a of assets.values()) {
    try { if (a.url?.startsWith('blob:')) URL.revokeObjectURL(a.url); } catch { }
  }
  assets.clear();
  for (const id of [...els.keys()]) disposeElement(id);
  emit('assets');
}

function walkClips(clips, fn) {
  for (const c of clips || []) {
    fn(c);
    if (c.sub?.clips) walkClips(c.sub.clips, fn);
  }
}
export function collectAssetIds(project) {
  const set = new Set();
  walkClips(project?.clips, (c) => { if (c.assetId) set.add(c.assetId); });
  return set;
}
function remapAssetId(project, from, to) {
  walkClips(project?.clips, (c) => { if (c.assetId === from) c.assetId = to; });
}

/**
 * Mídia antiga/compartilhada: adota para o projeto ativo ou copia e
 * remapeia os clipes (mantendo cada projeto com a sua biblioteca).
 */
async function adoptReferenced(project, pid) {
  const refs = collectAssetIds(project);
  let dirty = false;
  for (const id of refs) {
    if (assets.has(id)) continue;
    const row = await getMediaRow(id).catch(() => null);
    if (!row) continue;
    if (!row.projectId) {
      row.projectId = pid;
      await putMedia(row);
      loadAssetRow(row);
    } else if (row.projectId !== pid) {
      const nid = 'm_' + uid();
      await putMedia({ ...row, id: nid, projectId: pid });
      remapAssetId(project, id, nid);
      loadAssetRow({ ...row, id: nid });
      dirty = true;
    }
  }
  if (dirty) { try { saveProjectRow(project); } catch { } }
}

/** Carrega a biblioteca do projeto ativo (exclusiva por projeto). */
export async function restoreAssets(project = null) {
  const pid = project?.id || Session.projectId;
  try {
    const rows = pid ? await getMediaByProject(pid) : await allMedia();
    for (const r of rows) loadAssetRow(r);
    if (project && pid) await adoptReferenced(project, pid);
  } catch (e) { console.warn('restore falhou', e); }
  emit('assets');
}

/** Apaga a biblioteca de um projeto (inclusive mídias antigas sem dono que ele referencia). */
export async function purgeProjectMedia(projectId) {
  try {
    const p = loadProjectRow(projectId);
    if (p) {
      for (const id of collectAssetIds(p)) {
        const row = await getMediaRow(id).catch(() => null);
        if (row && (!row.projectId || row.projectId === projectId)) await delMedia(id).catch(() => { });
      }
    }
    await deleteMediaOfProject(projectId);
  } catch (e) { console.warn('purge falhou', e); }
}

export async function removeAsset(id) {
  dropFrames(id);
  assets.delete(id);
  try { await delMedia(id); } catch { }
  emit('assets');
}

/* ------------------------- elementos de mídia ------------------------- */
export function elementFor(clip) {
  if (!clip || !clip.assetId) return null;
  const asset = assets.get(clip.assetId);
  if (!asset) return null;
  let rec = els.get(clip.id);
  if (rec && rec.assetId === clip.assetId) { rec.lastUsed = performance.now(); return rec; }
  if (rec) disposeElement(clip.id);
  let el;
  if (asset.kind === 'image') {
    el = new Image();
    el.decoding = 'async';
    el.addEventListener('load', () => emit('elementdata', clip.id));
    el.addEventListener('error', () => emit('elementdata', clip.id));
    el.src = asset.url;
  }
  else {
    el = document.createElement(asset.kind === 'audio' ? 'audio' : 'video');
    el.src = asset.url; el.preload = 'auto'; el.playsInline = true;
    el.crossOrigin = 'anonymous';
    el.loop = false;
    el.addEventListener('seeked', () => emit('seeked', clip.id));
    el.addEventListener('loadeddata', () => emit('elementdata', clip.id));
  }
  rec = { el, kind: asset.kind, assetId: clip.assetId, lastUsed: performance.now(), gain: null };
  els.set(clip.id, rec);
  return rec;
}

export function disposeElement(clipId) {
  const rec = els.get(clipId);
  if (!rec) return;
  try {
    if (rec.el.pause) rec.el.pause();
    if (rec.gain) rec.gain.disconnect();
    rec.el.removeAttribute('src');
    rec.el.load?.();
  } catch { }
  els.delete(clipId);
}

export function allElements() { return els; }

/** Limita elementos vivos para não estourar RAM. */
export function sweepElements(keepIds) {
  const now = performance.now();
  const idle = [...els.entries()].filter(([id, r]) => !keepIds.has(id) && !r.el.paused);
  const all = [...els.entries()].sort((a, b) => a[1].lastUsed - b[1].lastUsed);
  let excess = all.length - 16;
  for (const [id, r] of all) {
    if (excess <= 0) break;
    if (keepIds.has(id)) continue;
    if (now - r.lastUsed < 8000) continue;
    if (!r.el.paused) r.el.pause();
    disposeElement(id);
    excess--;
  }
}
