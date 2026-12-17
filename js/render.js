import { S, clipsOf, trackHidden, trackOpacity, crossfadeMul } from './state.js';
import { assets, elementFor } from './media.js';
import { clamp, lerp } from './util.js';
import { transformAt, maskAt } from './keyframes.js';

export const FONTS = [
  { id: 'Inter', css: 'Inter, system-ui, sans-serif', label: 'Inter' },
  { id: 'Poppins', css: 'Poppins, sans-serif', label: 'Poppins' },
  { id: 'Montserrat', css: 'Montserrat, sans-serif', label: 'Montserrat' },
  { id: 'Roboto', css: 'Roboto, sans-serif', label: 'Roboto' },
  { id: 'Oswald', css: 'Oswald, sans-serif', label: 'Oswald' },
  { id: 'Bebas Neue', css: '"Bebas Neue", Impact, sans-serif', label: 'Bebas Neue' },
  { id: 'Anton', css: 'Anton, Impact, sans-serif', label: 'Anton' },
  { id: 'Archivo Black', css: '"Archivo Black", sans-serif', label: 'Archivo Black' },
  { id: 'Playfair Display', css: '"Playfair Display", Georgia, serif', label: 'Playfair' },
  { id: 'Space Grotesk', css: '"Space Grotesk", monospace', label: 'Space Grotesk' },
  { id: 'Georgia', css: 'Georgia, serif', label: 'Georgia' },
  { id: 'Impact', css: 'Impact, sans-serif', label: 'Impact' },
];

export const BLEND_MODES = [
  'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge',
  'color-burn', 'hard-light', 'soft-light', 'difference', 'exclusion', 'hue',
  'saturation', 'color', 'luminosity',
];

const BLEND = {
  normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay',
  darken: 'darken', lighten: 'lighten', 'color-dodge': 'color-dodge',
  'color-burn': 'color-burn', 'hard-light': 'hard-light', 'soft-light': 'soft-light',
  difference: 'difference', exclusion: 'exclusion', hue: 'hue',
  saturation: 'saturation', color: 'color', luminosity: 'luminosity',
};

const B = { W: 0, H: 0, content: null, tmp: null, prev: null, scratch: null };
let fitBuf = null;
const easeOut = (p) => 1 - (1 - p) * (1 - p);

export function ensureBuffers(W, H) {
  if (B.W === W && B.H === H && B.content) return;
  for (const k of ['content', 'tmp', 'prev', 'scratch']) {
    const c = B[k] || document.createElement('canvas');
    c.width = W; c.height = H;
    B[k] = c;
  }
  B.W = W; B.H = H;
}

export function cssFilter(adj = {}, extraBlur = 0) {
  const p = [];
  if (adj.brightness != null && adj.brightness !== 1) p.push(`brightness(${adj.brightness})`);
  if (adj.contrast != null && adj.contrast !== 1) p.push(`contrast(${adj.contrast})`);
  if (adj.saturate != null && adj.saturate !== 1) p.push(`saturate(${adj.saturate})`);
  if (adj.hue) p.push(`hue-rotate(${adj.hue}deg)`);
  if (adj.sepia) p.push(`sepia(${adj.sepia})`);
  if (adj.gray) p.push(`grayscale(${adj.gray})`);
  if (adj.invert) p.push(`invert(${adj.invert})`);
  const bl = (adj.blur || 0) + (extraBlur || 0);
  if (bl) p.push(`blur(${bl}px)`);
  return p.length ? p.join(' ') : 'none';
}

export function sourceTime(clip, t) {
  const local = Math.max(0, t - clip.start);
  const sp = clip.speed || 1;
  let st = clip.reverse ? clip.trimIn + (clip.dur - local) * sp : clip.trimIn + local * sp;
  return Math.max(0, st);
}

/* ------------------------------- estado ------------------------------- */
function clipState(clip, track, t, alphaMul = 1) {
  const local = t - clip.start;
  const dur = clip.dur;
  let tr = transformAt(clip, local);
  let shakeBlur = 0;
  const sh = clip.shake;
  if (sh && (Math.abs(sh.x || 0) + Math.abs(sh.y || 0)) > 0.01) {
    const ph = local * (sh.speed || 6);
    const ox = (Math.sin(ph * 6.1) * 0.6 + Math.sin(ph * 11.3 + 1.7) * 0.4) * (sh.x || 0);
    const oy = (Math.sin(ph * 5.3 + 2.1) * 0.6 + Math.sin(ph * 9.7 + 0.4) * 0.4) * (sh.y || 0);
    tr = { ...tr, x: (tr.x || 0) + ox, y: (tr.y || 0) + oy };
    if ((sh.blur || 0) > 0.001) shakeBlur = (sh.blur || 0) * (Math.abs(ox) + Math.abs(oy)) * 0.06;
  }
  let alpha = clamp(trackOpacity(track), 0, 1) * clamp(tr.opacity ?? 1, 0, 1) * alphaMul;
  let scale = tr.scale || 1;
  const a = clip.anim || {};
  if (a.fadeIn > 0) alpha *= clamp(local / a.fadeIn, 0, 1);
  if (a.fadeOut > 0) alpha *= clamp((dur - local) / a.fadeOut, 0, 1);
  if (a.zoomIn > 0) scale *= lerp(1.2, 1, easeOut(clamp(local / a.zoomIn, 0, 1)));
  if (a.zoomOut > 0) scale *= lerp(1.2, 1, easeOut(clamp((dur - local) / a.zoomOut, 0, 1)));
  if (a.zoomFull > 0) scale *= 1 + a.zoomFull * clamp(local / dur, 0, 1);

  let veil = null, veilA = 0, extraBlur = shakeBlur;
  const ti = clip.trans?.in, to = clip.trans?.out;
  if (ti && ti.dur > 0 && local < ti.dur) {
    const p = clamp(local / ti.dur, 0, 1);
    if (ti.type === 'blur') { extraBlur += (1 - p) * 24; alpha *= p; }
    else if (ti.type === 'black' || ti.type === 'white') { veil = ti.type; veilA = 1 - p; }
  }
  if (to && to.dur > 0 && local > dur - to.dur) {
    const p = clamp((dur - local) / to.dur, 0, 1);
    if (to.type === 'blur') { extraBlur += (1 - p) * 24; alpha *= p; }
    else if (to.type === 'black' || to.type === 'white') { veil = to.type; veilA = Math.max(veilA, 1 - p); }
  }
  return { alpha: clamp(alpha, 0, 1), scale, veil, veilA, extraBlur, local, tr };
}

function visibleClips(track, t) {
  const list = clipsOf(track.id);
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    const local = t - c.start;
    if (local < 0 || local >= c.dur) continue;
    out.push({ clip: c, tt: t, alphaMul: 1 });
    seen.add(c.id);
    const ti = c.trans?.in;
    if (ti && ti.type === 'mix' && ti.dur > 0 && local < ti.dur) {
      const prev = list[i - 1];
      if (prev && !seen.has(prev.id)) {
        const p = clamp(local / ti.dur, 0, 1);
        out.push({ clip: prev, tt: prev.start + prev.dur - 0.001, alphaMul: 1 - p });
        seen.add(prev.id);
      }
    }
  }
  for (const o of out) {
    const ti = o.clip.trans?.in;
    if (ti && ti.type === 'mix' && ti.dur > 0) {
      const l = Math.max(0, o.tt - o.clip.start);
      if (l < ti.dur) o.alphaMul *= clamp(l / ti.dur, 0, 1);
    }
  }
  // crossfade automático nos overlaps da mesma trilha
  for (const o of out) if (o.tt === t) o.alphaMul *= crossfadeMul(o.clip, t, list);
  return out;
}

export function activeFilter(track, t) {
  if (!track || track.type !== 'filter' || trackHidden(track)) return null;
  const c = clipsOf(track.id).find((x) => t >= x.start && t < x.start + x.dur);
  return c || null;
}

/* ------------------------------ desenho ------------------------------ */
function drawMedia(c, clip, t, st, scratch) {
  const rec = elementFor(clip);
  const asset = assets.get(clip.assetId);
  const el = rec?.el;
  const tr = st.tr || clip.transform;
  const pw = S.project.width, ph = S.project.height;
  const blend = scratch ? 'source-over' : BLEND[tr.blend && tr.blend !== 'normal' ? tr.blend : 'normal'];

  let vw = 0, vh = 0;
  if (el && rec.kind === 'image') { vw = el.naturalWidth; vh = el.naturalHeight; }
  else if (el) { vw = el.videoWidth; vh = el.videoHeight; }
  if (!vw || !vh) {
    c.save();
    c.globalAlpha = st.alpha;
    c.fillStyle = 'rgba(255,60,60,.14)';
    c.fillRect(pw / 2 - 200, ph / 2 - 80, 400, 160);
    c.fillStyle = '#ffb3b3';
    c.font = '600 28px Inter, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(asset ? 'carregando…' : 'mídia offline', pw / 2, ph / 2);
    c.restore();
    return;
  }

  const base = Math.min(pw / vw, ph / vh);
  const s = base * st.scale;
  const crop = clip.crop || { on: false, x: 0, y: 0, w: 1, h: 1 };
  const sx = crop.on ? vw * crop.x : 0;
  const sy = crop.on ? vh * crop.y : 0;
  const sw = crop.on ? Math.max(1, vw * crop.w) : vw;
  const sh = crop.on ? Math.max(1, vh * crop.h) : vh;

  const adv = !scratch && needsPixelAdjust(clip.adjust);
  if (!adv) {
    c.save();
    c.globalAlpha = st.alpha;
    c.globalCompositeOperation = blend;
    c.filter = cssFilter(clip.adjust, st.extraBlur);
    c.translate(pw / 2 + (tr.x || 0), ph / 2 + (tr.y || 0));
    c.rotate(((tr.rot || 0) * Math.PI) / 180);
    c.scale(s * (tr.sx ?? 1) * (tr.mirrorX ? -1 : 1), s * (tr.sy ?? 1) * (tr.mirrorY ? -1 : 1));
    try { c.drawImage(el, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh); } catch { }
    c.restore();
  } else {
    // processa o quadro inteiro (ajustes tonais reais, estilo Photoshop)
    const m = c.getTransform();
    const W = Math.max(2, Math.round(pw * m.a)), H = Math.max(2, Math.round(ph * m.d));
    const buf = adjustBuffer(W, H);
    const bc = buf.getContext('2d', { willReadFrequently: true });
    bc.setTransform(1, 0, 0, 1, 0, 0);
    bc.clearRect(0, 0, W, H);
    bc.setTransform(m.a, 0, 0, m.d, 0, 0);
    bc.globalAlpha = 1;
    bc.filter = cssFilter(clip.adjust, st.extraBlur);
    bc.translate(pw / 2 + (tr.x || 0), ph / 2 + (tr.y || 0));
    bc.rotate(((tr.rot || 0) * Math.PI) / 180);
    bc.scale(s * (tr.sx ?? 1) * (tr.mirrorX ? -1 : 1), s * (tr.sy ?? 1) * (tr.mirrorY ? -1 : 1));
    try { bc.drawImage(el, sx, sy, sw, sh, -sw / 2, -sh / 2, sw, sh); } catch { }
    bc.filter = 'none';
    bc.setTransform(1, 0, 0, 1, 0, 0);
    applyPixelAdjust(bc, W, H, clip.adjust);
    c.save();
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.globalAlpha = st.alpha;
    c.globalCompositeOperation = blend;
    c.drawImage(buf, 0, 0);
    c.restore();
  }
}

function wrapText(c, text, maxW) {
  const out = [];
  for (const para of String(text ?? '').split('\n')) {
    if (!para) { out.push(''); continue; }
    const words = para.split(/\s+/);
    let line = '';
    for (const w of words) {
      const test = line ? line + ' ' + w : w;
      if (c.measureText(test).width > maxW && line) { out.push(line); line = w; }
      else line = test;
    }
    out.push(line);
  }
  return out;
}

function drawText(c, clip, t, st, scratch) {
  const txt = clip.text || {};
  const tr = st.tr || clip.transform;
  const pw = S.project.width, ph = S.project.height;
  const font = FONTS.find((f) => f.id === txt.font) || FONTS[0];
  const size = txt.size || 72;
  const weight = txt.weight || 700;
  const lh = size * (txt.lh || 1.16);
  const pad = txt.pad ?? 0;
  const boxW = txt.boxW || pw * 0.86;
  const lineOffset = (lh - size) / 2;

  c.save();
  c.globalAlpha = st.alpha;
  c.globalCompositeOperation = scratch ? 'source-over' : BLEND[tr.blend || 'normal'];
  c.filter = cssFilter(clip.adjust);
  c.translate(pw / 2 + (tr.x || 0), ph / 2 + (tr.y || 0));
  c.rotate(((tr.rot || 0) * Math.PI) / 180);

  // animação intrínseca do texto
  const local = Math.max(0, t - clip.start);
  const prog = clamp(local / Math.max(0.2, clip.dur), 0, 1);
  const ta = txt.anim || 'none';
  let sxExtra = 1, syExtra = 1, dy = 0, content = txt.content ?? '';
  if (ta === 'pop') { const p = easeOut(clamp(local / 0.45, 0, 1)); sxExtra = syExtra = lerp(0.7, 1, p); }
  if (ta === 'rise') { const p = easeOut(clamp(local / 0.6, 0, 1)); dy = lerp(60, 0, p); c.globalAlpha *= p; }
  if (ta === 'type') { content = content.slice(0, Math.ceil(content.length * clamp(local / Math.min(3, clip.dur * 0.8), 0, 1))); }
  if (ta === 'bounce') { const p = clamp(local / 0.7, 0, 1); syExtra = 1 + Math.sin(p * Math.PI * 3) * 0.06 * (1 - p); }

  c.scale(st.scale * sxExtra * (tr.sx ?? 1) * (tr.mirrorX ? -1 : 1), st.scale * syExtra * (tr.sy ?? 1) * (tr.mirrorY ? -1 : 1));
  c.translate(0, dy);

  c.font = `${weight} ${size}px ${font.css}`;
  if ('letterSpacing' in c) c.letterSpacing = `${txt.tracking || 0}px`;
  c.textBaseline = 'top';
  const upper = txt.upper ? String(content).toUpperCase() : content;
  const lines = wrapText(c, upper, boxW);
  let maxLine = 0;
  for (const l of lines) maxLine = Math.max(maxLine, c.measureText(l).width);
  const bw = Math.min(boxW, maxLine) + pad * 2;
  const bh = lines.length * lh + pad * 2;

  // fundo
  if (txt.bg && txt.bgAlpha !== 0) {
    c.save();
    c.globalAlpha *= txt.bgAlpha ?? 0.6;
    c.fillStyle = txt.bg;
    roundRect(c, -bw / 2, -bh / 2, bw, bh, txt.radius ?? 8);
    c.fill();
    c.restore();
  }
  if (txt.border && txt.borderW) {
    c.strokeStyle = txt.border;
    c.lineWidth = txt.borderW;
    roundRect(c, -bw / 2, -bh / 2, bw, bh, txt.radius ?? 8);
    c.stroke();
  }

  if (txt.shadow !== false) {
    c.shadowColor = txt.shadowColor || 'rgba(0,0,0,.55)';
    c.shadowBlur = txt.shadowBlur ?? 18;
    c.shadowOffsetY = txt.shadowY ?? 4;
  }
  c.fillStyle = txt.color || '#ffffff';
  c.textAlign = txt.align === 'left' ? 'left' : txt.align === 'right' ? 'right' : 'center';
  const ax = txt.align === 'left' ? -bw / 2 + pad : txt.align === 'right' ? bw / 2 - pad : 0;
  lines.forEach((line, i) => {
    const y = -bh / 2 + pad + i * lh + lineOffset;
    if (txt.border && txt.borderW) {
      const sc = c.shadowColor; c.shadowColor = 'transparent';
      c.strokeStyle = txt.border; c.lineWidth = txt.borderW * 2;
      c.strokeText(line, ax, y);
      c.shadowColor = sc;
    }
    c.fillText(line, ax, y);
  });
  c.restore();
}

function roundRect(c, x, y, w, h, r) {
  r = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

/* ------------------------- clipes compostos ------------------------- */
const compBufs = new Map();
function compBufsFor(depth, W, H) {
  let b = compBufs.get(depth);
  if (!b) {
    b = { acc: document.createElement('canvas'), tmp: document.createElement('canvas'), mask: document.createElement('canvas') };
    compBufs.set(depth, b);
  }
  for (const cv of [b.acc, b.tmp, b.mask]) if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  return b;
}

/** Estado efetivo de uma subcamada (grupos internos do composto). */
function subTrackView(track, tracks) {
  const g = track.groupId ? tracks.find((t) => t.id === track.groupId && t.type === 'group') : null;
  const g2 = g?.groupId ? tracks.find((t) => t.id === g.groupId && t.type === 'group') : null;
  return {
    ...track,
    hidden: !!(track.hidden || g?.hidden || g2?.hidden),
    muted: !!(track.muted || g?.muted || g2?.muted),
    opacity: (track.opacity ?? 1) * (g?.opacity ?? 1) * (g2?.opacity ?? 1),
    volume: (track.volume ?? 1) * (g?.volume ?? 1) * (g2?.volume ?? 1),
    groupId: null,
  };
}

/** Desenha o conteúdo interno do composto (camadas, filtros, grupos) num buffer. */
function drawCompoundContent(clip, t, W, H, depth) {
  const bufs = compBufsFor(depth, W, H);
  const acc = bufs.acc.getContext('2d');
  acc.setTransform(1, 0, 0, 1, 0, 0);
  acc.globalAlpha = 1; acc.globalCompositeOperation = 'source-over'; acc.filter = 'none';
  acc.clearRect(0, 0, W, H);
  const sub = clip.sub || {};
  const tracks = sub.tracks || [];
  const list = [...tracks].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  let pendingMask = null;
  for (let i = list.length - 1; i >= 0; i--) {
    const track = subTrackView(list[i], tracks);
    if (track.hidden) continue;
    if (track.type === 'filter') {
      const fc = (sub.clips || []).find((x) => x.trackId === track.id && t >= x.start && t < x.start + x.dur);
      if (!fc) continue;
      if (track.filterMode === 'mask') { pendingMask = fc; continue; }
      const tmp = bufs.tmp.getContext('2d');
      tmp.setTransform(1, 0, 0, 1, 0, 0); tmp.clearRect(0, 0, W, H);
      tmp.globalAlpha = 1; tmp.globalCompositeOperation = 'source-over'; tmp.filter = 'none';
      tmp.drawImage(bufs.acc, 0, 0);
      acc.setTransform(1, 0, 0, 1, 0, 0);
      acc.clearRect(0, 0, W, H);
      acc.filter = cssFilter(fc.adjust);
      acc.globalAlpha = 1;
      acc.drawImage(bufs.tmp, 0, 0);
      acc.filter = 'none';
      continue;
    }
    const masked = !!pendingMask;
    const target = masked ? bufs.tmp.getContext('2d') : acc;
    if (masked) {
      target.setTransform(1, 0, 0, 1, 0, 0);
      target.clearRect(0, 0, W, H);
      target.globalAlpha = 1; target.globalCompositeOperation = 'source-over'; target.filter = 'none';
    }
    const tclips = (sub.clips || []).filter((x) => x.trackId === track.id).sort((a, b) => a.start - b.start);
    for (const ch of tclips) {
      if (t < ch.start || t >= ch.start + ch.dur) continue;
      try { drawClip(target, ch, track, t, crossfadeMul(ch, t, tclips), W, H, depth + 1); }
      catch (e) { console.warn('composto falhou', ch.id, e); }
    }
    if (masked) {
      acc.save();
      acc.setTransform(1, 0, 0, 1, 0, 0);
      acc.globalAlpha = clamp(pendingMask.transform?.opacity ?? 1, 0, 1);
      acc.filter = cssFilter(pendingMask.adjust);
      acc.drawImage(bufs.tmp, 0, 0);
      acc.filter = 'none';
      acc.restore();
      pendingMask = null;
    }
  }
  return bufs;
}

function drawCompound(dctx, clip, t, st, W, H, depth) {
  if (!clip.sub?.clips?.length) return;
  const pw = S.project.width, ph = S.project.height;
  const tr = st.tr || clip.transform;
  const bufs = drawCompoundContent(clip, t, W, H, depth);
  dctx.save();
  dctx.translate(pw / 2 + (tr.x || 0), ph / 2 + (tr.y || 0));
  dctx.rotate(((tr.rot || 0) * Math.PI) / 180);
  dctx.scale((tr.scale || 1) * (tr.sx ?? 1) * (tr.mirrorX ? -1 : 1), (tr.scale || 1) * (tr.sy ?? 1) * (tr.mirrorY ? -1 : 1));
  dctx.translate(-pw / 2, -ph / 2);
  const ga = dctx.globalAlpha;
  dctx.globalAlpha = ga * clamp(st.alpha, 0, 1);
  dctx.drawImage(bufs.acc, 0, 0, pw, ph);
  dctx.globalAlpha = ga;
  dctx.restore();
}

function drawClip(dctx, clip, track, t, alphaMul, W, H, depth = 0) {
  if (clip.type === 'audio' || clip.type === 'filter') return;
  const st = clipState(clip, track, t, alphaMul);
  if (st.alpha <= 0.001) return;
  const pw = S.project.width, ph = S.project.height;
  const sx = W / pw, sy = H / ph;
  const blend = BLEND[clip.transform.blend !== 'normal' ? clip.transform.blend : (track.blend !== 'normal' ? track.blend : 'normal')];

  const paint = (c, scratch) => {
    if (clip.type === 'compound') drawCompound(c, clip, t, st, W, H, depth);
    else if (clip.type === 'text') drawText(c, clip, t, st, scratch);
    else drawMedia(c, clip, t, st, scratch);
  };

  if (clip.mask?.on && S.maskPreviewHide !== clip.id) {
    const maskCv = compBufsFor(depth, W, H).mask;
    const sc = maskCv.getContext('2d');
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.clearRect(0, 0, W, H);
    sc.setTransform(sx, 0, 0, sy, 0, 0);
    paint(sc, true);
    // máscara em coordenadas de projeto
    sc.setTransform(1, 0, 0, 1, 0, 0);
    sc.globalCompositeOperation = 'destination-in';
    sc.fillStyle = '#fff';
    const m = maskAt(clip, clamp(t - clip.start, 0, clip.dur));
    const mx = m.x * W, my = m.y * H, mw = m.w * W, mh = m.h * H;
    const feather = Math.max(0, m.feather || 0) * (W / Math.max(1, S.project.width));
    const shapePath = () => {
      if (m.shape === 'ellipse') {
        sc.beginPath();
        sc.ellipse(mx + mw / 2, my + mh / 2, mw / 2, mh / 2, 0, 0, Math.PI * 2);
      } else {
        const rad = Math.max(0, Math.min((m.radius || 0) * (W / Math.max(1, S.project.width)), mw / 2, mh / 2));
        if (rad > 0.5) roundRect(sc, mx, my, mw, mh, rad);
        else { sc.beginPath(); sc.rect(mx, my, mw, mh); }
      }
    };
    if (m.invert) {
      sc.fillRect(0, 0, W, H);
      sc.globalCompositeOperation = 'destination-out';
      if (feather > 0.25) sc.filter = `blur(${feather}px)`;
      shapePath();
      sc.fill();
    } else {
      if (feather > 0.25) sc.filter = `blur(${feather}px)`;
      shapePath();
      sc.fill();
    }
    sc.filter = 'none';
    sc.globalCompositeOperation = 'source-over';

    dctx.save();
    dctx.setTransform(1, 0, 0, 1, 0, 0);
    dctx.globalAlpha = 1;
    dctx.globalCompositeOperation = blend;
    dctx.drawImage(maskCv, 0, 0);
    dctx.restore();
  } else {
    dctx.save();
    dctx.setTransform(sx, 0, 0, sy, 0, 0);
    paint(dctx, false);
    dctx.restore();
  }

  if (st.veil) {
    dctx.save();
    dctx.setTransform(1, 0, 0, 1, 0, 0);
    dctx.globalAlpha = clamp(st.veilA, 0, 1);
    dctx.fillStyle = st.veil === 'white' ? '#ffffff' : '#000000';
    dctx.fillRect(0, 0, W, H);
    dctx.restore();
  }
}

function trackEntranceFilter(tracks, i, t) {
  // o filtro logo acima (índice i-1) em modo máscara?
  for (let j = i - 1; j >= 0; j--) {
    const tr = tracks[j];
    if (trackHidden(tr)) continue;
    return tr.type === 'filter' && tr.filterMode === 'mask' ? activeFilter(tr, t) : null;
  }
  return null;
}

function drawTrack(dctx, track, t, W, H) {
  const list = visibleClips(track, t);
  for (const o of list) {
    try { drawClip(dctx, o.clip, track, o.tt, o.alphaMul, W, H); }
    catch (e) { console.warn('clip falhou', o.clip.id, e); }
  }
}

/* ------------------------------- frame ------------------------------- */
export function renderFrame(outCtx, W, H, t) {
  const p = S.project;
  if (!p) { outCtx.setTransform(1, 0, 0, 1, 0, 0); outCtx.fillStyle = '#000'; outCtx.fillRect(0, 0, W, H); return; }
  ensureBuffers(W, H);
  const content = B.content.getContext('2d');
  content.setTransform(1, 0, 0, 1, 0, 0);
  content.globalAlpha = 1;
  content.globalCompositeOperation = 'source-over';
  content.filter = 'none';
  content.clearRect(0, 0, W, H);

  const tracks = p.tracks;
  let lastDrawn = null;
  let prevSnapValid = false;

  for (let i = tracks.length - 1; i >= 0; i--) {
    const track = tracks[i];
    if (trackHidden(track)) continue;

    if (track.type === 'filter') {
      const fc = activeFilter(track, t);
      if (!fc) continue;
      const adj = fc.adjust;
      if (track.filterMode === 'mask' && lastDrawn && prevSnapValid) {
        const tmp = B.tmp.getContext('2d');
        tmp.setTransform(1, 0, 0, 1, 0, 0); tmp.clearRect(0, 0, W, H);
        tmp.globalAlpha = 1; tmp.globalCompositeOperation = 'source-over';
        tmp.filter = cssFilter(adj);
        drawTrack(tmp, lastDrawn, t, W, H);
        tmp.filter = 'none';
        // ajustes tonais novos (exposição, contraste real, etc.)
        if (needsPixelAdjust(adj)) applyPixelAdjust(tmp, W, H, adj);
        content.setTransform(1, 0, 0, 1, 0, 0);
        content.globalAlpha = 1; content.globalCompositeOperation = 'source-over'; content.filter = 'none';
        content.drawImage(B.prev, 0, 0);
        content.globalAlpha = clamp(fc.transform?.opacity ?? 1, 0, 1);
        content.drawImage(B.tmp, 0, 0);
        content.globalAlpha = 1;
      } else {
        const tmp = B.tmp.getContext('2d');
        tmp.setTransform(1, 0, 0, 1, 0, 0); tmp.clearRect(0, 0, W, H);
        tmp.globalAlpha = 1; tmp.globalCompositeOperation = 'source-over'; tmp.filter = 'none';
        tmp.drawImage(B.content, 0, 0);
        content.setTransform(1, 0, 0, 1, 0, 0);
        content.clearRect(0, 0, W, H);
        content.filter = cssFilter(adj);
        content.globalAlpha = 1;
        content.drawImage(B.tmp, 0, 0);
        content.filter = 'none';
        if (needsPixelAdjust(adj)) applyPixelAdjust(content, W, H, adj);
      }
      continue;
    }

    // snapshot antes da última camada, se o filtro acima for máscara
    const nextFilter = trackEntranceFilter(tracks, i, t);
    if (nextFilter) {
      const pv = B.prev.getContext('2d');
      pv.setTransform(1, 0, 0, 1, 0, 0);
      pv.clearRect(0, 0, W, H);
      pv.globalAlpha = 1; pv.globalCompositeOperation = 'source-over'; pv.filter = 'none';
      pv.drawImage(B.content, 0, 0);
      prevSnapValid = true;
    } else prevSnapValid = false;

    drawTrack(content, track, t, W, H);
    lastDrawn = track;
  }

  outCtx.setTransform(1, 0, 0, 1, 0, 0);
  outCtx.globalAlpha = 1;
  outCtx.globalCompositeOperation = 'source-over';
  outCtx.filter = 'none';
  outCtx.fillStyle = p.bg || '#000';
  outCtx.fillRect(0, 0, W, H);
  outCtx.drawImage(B.content, 0, 0);
}

/** Renderiza mantendo a proporção do projeto (letterbox) em qualquer resolução de saída. */
export function renderFrameFit(outCtx, W, H, t) {
  const p = S.project;
  const pw = p.width || 1, ph = p.height || 1;
  if (Math.abs(W / H - pw / ph) < 0.002) { renderFrame(outCtx, W, H, t); return; }
  const fit = Math.min(W / pw, H / ph);
  const bw = Math.max(2, Math.round(pw * fit));
  const bh = Math.max(2, Math.round(ph * fit));
  fitBuf ||= document.createElement('canvas');
  if (fitBuf.width !== bw || fitBuf.height !== bh) { fitBuf.width = bw; fitBuf.height = bh; }
  const fc = fitBuf.getContext('2d');
  fc.setTransform(1, 0, 0, 1, 0, 0);
  fc.globalAlpha = 1;
  fc.globalCompositeOperation = 'source-over';
  renderFrame(fc, bw, bh, t);
  outCtx.setTransform(1, 0, 0, 1, 0, 0);
  outCtx.globalAlpha = 1;
  outCtx.globalCompositeOperation = 'source-over';
  outCtx.filter = 'none';
  outCtx.fillStyle = p.bg || '#000';
  outCtx.fillRect(0, 0, W, H);
  outCtx.drawImage(fitBuf, Math.round((W - bw) / 2), Math.round((H - bh) / 2));
}

/* --------------------------- ajustes de cor (CPU) --------------------------- */
const ADJ_KEYS = ['exposure', 'tone', 'highlights', 'shadows', 'whites', 'blacks', 'temperature', 'tint', 'vibrance', 'saturation', 'sharpen', 'clarity', 'noise', 'fade', 'vignette'];

function needsPixelAdjust(a) {
  return !!a && ADJ_KEYS.some((k) => Math.abs(a[k] || 0) > 0.001);
}

const ABUF = { cv: null };
function adjustBuffer(W, H) {
  if (!ABUF.cv) ABUF.cv = document.createElement('canvas');
  if (ABUF.cv.width !== W || ABUF.cv.height !== H) { ABUF.cv.width = W; ABUF.cv.height = H; }
  return ABUF.cv;
}

/** Curva tonal por luminância (exposição, contraste em S, zonas, fade). */
function toneLUT(a) {
  const lut = new Uint8ClampedArray(256);
  const c = a.tone || 0;
  const zone = (v, center, width) => Math.exp(-((v - center) ** 2) / (2 * width * width));
  for (let i = 0; i < 256; i++) {
    let x = i / 255;
    x *= 2 ** (a.exposure || 0);
    x = Math.max(0, Math.min(1, x));
    if (c) { const s = x * x * (3 - 2 * x); x = x + c * (s - x); }
    x += (a.shadows || 0) * 0.32 * zone(x, 0.22, 0.18);
    x += (a.highlights || 0) * 0.32 * zone(x, 0.8, 0.16);
    x += (a.blacks || 0) * 0.22 * Math.max(0, 1 - x / 0.35);
    x += (a.whites || 0) * 0.22 * Math.max(0, (x - 0.65) / 0.35);
    const f = a.fade || 0;
    if (f) x = x * (1 - 0.45 * f) + 0.16 * f;
    lut[i] = Math.round(Math.max(0, Math.min(1, x)) * 255);
  }
  return lut;
}

/** Blur 5×5 separável da luminância (para sharpen/clarity). */
function blurLuma(d, W, H) {
  const L = new Float32Array(W * H);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) L[p] = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  const tmp = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let k = -2; k <= 2; k++) { const xx = x + k; if (xx < 0 || xx >= W) continue; s += L[row + xx]; n++; }
      tmp[row + x] = s / n;
    }
  }
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let s = 0, n = 0;
      for (let k = -2; k <= 2; k++) { const yy = y + k; if (yy < 0 || yy >= H) continue; s += tmp[yy * W + x]; n++; }
      out[y * W + x] = s / n;
    }
  }
  return out;
}

/** Aplica os ajustes tonais/cor/detalhe no canvas (pixels reais). */
export function applyPixelAdjust(ctx, W, H, a) {
  if (!needsPixelAdjust(a)) return;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  const lut = toneLUT(a);
  const temp = (a.temperature || 0) * 38;
  const tint = (a.tint || 0) * 32;
  const vib = a.vibrance || 0;
  const sat = a.saturation || 0;
  const noise = (a.noise || 0) * 56;
  const vig = a.vignette || 0;
  const cx = W / 2, cy = H / 2;
  const maxR = Math.hypot(cx, cy) || 1;
  const blur = (a.sharpen || 0) > 0.001 || (a.clarity || 0) > 0.001 ? blurLuma(d, W, H) : null;
  const sharp = (a.sharpen || 0) * 1.1;
  const clar = (a.clarity || 0) * 0.9;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0) continue;
    let r = d[i], g = d[i + 1], b = d[i + 2];
    // curva tonal na luminância: contraste geral preservando a cor
    const L0 = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const L1 = lut[Math.min(255, L0 | 0)];
    if (L1 !== L0) {
      if (L0 > 8) { const k = L1 / L0; r *= k; g *= k; b *= k; }
      else { const dl = L1 - L0; r += dl; g += dl; b += dl; }
    }
    if (temp) { r += temp; b -= temp; }
    if (tint) g -= tint;
    const L = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (sat || vib) {
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      const cur = mx > 0 ? (mx - mn) / mx : 0;
      const k = Math.max(0, 1 + sat + vib * (1 - cur) * 0.9);
      r = L + (r - L) * k; g = L + (g - L) * k; b = L + (b - L) * k;
    }
    if (blur) {
      const p = i / 4;
      const lm = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      const diff = lm - blur[p];
      const mid = 1 - Math.abs(lm / 255 - 0.5) * 1.2;
      const amt = diff * (sharp + clar * Math.max(0, mid));
      r += amt; g += amt; b += amt;
    }
    if (noise) { const nz = (Math.random() - 0.5) * noise; r += nz; g += nz; b += nz; }
    if (vig) {
      const p = i / 4;
      const px = p % W, py = (p / W) | 0;
      const rr = Math.hypot(px - cx, py - cy) / maxR;
      const f = 1 - vig * Math.max(0, Math.min(1, (rr - 0.45) / 0.55)) ** 1.6;
      r *= f; g *= f; b *= f;
    }
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
  }
  ctx.putImageData(img, 0, 0);
}

/** Tamanho natural do clipe em coordenadas de projeto (antes de escala). */
export function clipNaturalSize(clip) {
  const p = S.project;
  if (!p || !clip) return { w: 0, h: 0 };
  if (clip.type === 'compound') return { w: p.width, h: p.height };
  if (clip.type === 'text') {
    const txt = clip.text || {};
    const size = txt.size || 72;
    const lines = String(txt.content || '').split('\n');
    return {
      w: Math.min(txt.boxW || p.width * 0.86, p.width * 0.9),
      h: lines.length * size * (txt.lh || 1.16) + (txt.pad || 0) * 2,
    };
  }
  const asset = assets.get(clip.assetId);
  if (!asset?.width) return { w: 0, h: 0 };
  const base = Math.min(p.width / asset.width, p.height / asset.height);
  return { w: asset.width * base, h: asset.height * base };
}

/** Caixa do clipe em coordenadas de projeto (para arrastar no preview). */
export function clipBBox(clip) {
  const p = S.project;
  if (!p || !clip) return null;
  const tr = transformAt(clip, clamp(S.time - clip.start, 0, clip.dur));
  const nat = clipNaturalSize(clip);
  if (!nat.w || !nat.h) return null;
  const w = nat.w * (tr.scale || 1) * (tr.sx ?? 1);
  const h = nat.h * (tr.scale || 1) * (tr.sy ?? 1);
  return { x: p.width / 2 + (tr.x || 0) - w / 2, y: p.height / 2 + (tr.y || 0) - h / 2, w, h };
}

export function topClipAt(t) {
  const p = S.project;
  if (!p) return null;
  for (let i = 0; i < p.tracks.length; i++) {
    const tr = p.tracks[i];
    if (trackHidden(tr) || tr.type === 'filter') continue;
    const list = clipsOf(tr.id).filter((c) => t >= c.start && t < c.start + c.dur && c.type !== 'audio');
    if (list.length) return list[list.length - 1];
  }
  return null;
}
