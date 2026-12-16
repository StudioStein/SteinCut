import { S, projectDuration, crossfadeMul } from './state.js';
import { assets, elementFor, allElements, sweepElements } from './media.js';
import { sourceTime } from './render.js';
import { volumeAt } from './keyframes.js';
import { emit } from './bus.js';
import { clamp } from './util.js';

export const AudioBus = { ctx: null, master: null, rec: null, ready: false };

export function initAudio() {
  if (AudioBus.ctx) return AudioBus;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return AudioBus;
  const ctx = new AC({ latencyHint: 'interactive' });
  const master = ctx.createGain();
  master.gain.value = 1;
  const speakers = ctx.createGain();
  master.connect(speakers);
  speakers.connect(ctx.destination);
  const rec = ctx.createMediaStreamDestination();
  master.connect(rec);
  Object.assign(AudioBus, { ctx, master, speakers, rec, ready: true });
  return AudioBus;
}

let raf = 0;
let wall0 = 0;
let time0 = 0;
let renderFn = null;
let endFn = null;

export const setFrameRenderer = (fn) => { renderFn = fn; };
export const onPlayEnd = (fn) => { endFn = fn; };

function setGain(rec, clip, vol, t) {
  const bus = AudioBus;
  if (!bus.ctx || !rec || rec.kind === 'image') return;
  if (!rec.gain) {
    try {
      const src = bus.ctx.createMediaElementSource(rec.el);
      const g = bus.ctx.createGain();
      src.connect(g);
      g.connect(bus.master);
      rec.gain = g;
    } catch (e) { return; }
  }
  const local = t - clip.start;
  let v = volumeAt(clip, local) * vol;
  if (clip.audio?.muted) v = 0;
  if (clip.audio?.fadeIn > 0) v *= clamp(local / clip.audio.fadeIn, 0, 1);
  if (clip.audio?.fadeOut > 0) v *= clamp((clip.dur - local) / clip.audio.fadeOut, 0, 1);
  if (clip.anim?.fadeIn > 0) v *= clamp(local / clip.anim.fadeIn, 0, 1);
  if (clip.anim?.fadeOut > 0) v *= clamp((clip.dur - local) / clip.anim.fadeOut, 0, 1);
  rec.gain.gain.value = clamp(v, 0, 16);
}

/** Volume do composto no instante t (opacidade de áudio do clipe composto). */
function compoundVol(c, t) {
  const local = t - c.start;
  let v = c.audio?.muted ? 0 : volumeAt(c, local);
  if (c.audio?.fadeIn > 0) v *= clamp(local / c.audio.fadeIn, 0, 1);
  if (c.audio?.fadeOut > 0) v *= clamp((c.dur - local) / c.audio.fadeOut, 0, 1);
  return v;
}

export function updateElements(t) {
  const p = S.project;
  if (!p) return;
  const wanted = new Set();
  const walk = (tracks, clips, vol0) => {
    for (const track of tracks) {
      if (track.type === 'filter') continue;
      const g = track.groupId ? tracks.find((x) => x.id === track.groupId && x.type === 'group') : null;
      if (track.hidden || g?.hidden) continue;
      const vol = vol0 * (track.volume ?? 1) * (g?.volume ?? 1) * (track.muted || g?.muted ? 0 : 1);
      const tclips = clips.filter((c) => c.trackId === track.id).sort((a, b) => a.start - b.start);
      for (const c of tclips) {
        if (t < c.start || t >= c.start + c.dur) continue;
        if (c.type === 'compound') {
          walk(c.sub?.tracks || [], c.sub?.clips || [], vol * compoundVol(c, t));
          continue;
        }
        if (!c.assetId) continue;
        const asset = assets.get(c.assetId);
        if (!asset) continue;
        const rec = elementFor(c);
        if (!rec) continue;
        wanted.add(c.id);
        const el = rec.el;
        if (asset.kind === 'image') continue;
        const target = sourceTime(c, t);
        if (c.reverse) {
          if (!el.paused) el.pause();
          if (Math.abs((el.currentTime || 0) - target) > 0.05) { try { el.currentTime = target; } catch { } }
        } else {
          const sp = c.speed || 1;
          if (Math.abs((el.playbackRate || 1) - sp) > 0.001) { try { el.playbackRate = sp; } catch { } }
          const drift = Math.abs((el.currentTime || 0) - target);
          if (S.playing) {
            if (drift > 0.4) { try { el.currentTime = target; } catch { } }
            if (el.paused) { el.play().catch(() => { }); }
          } else {
            if (!el.paused) el.pause();
            if (drift > 0.06) { try { el.currentTime = target; } catch { } }
          }
        }
        setGain(rec, c, vol * crossfadeMul(c, t, tclips), t);
      }
    }
  };
  walk(p.tracks, p.clips, 1);
  for (const [id, rec] of allElements()) {
    if (!wanted.has(id) && rec.el.pause && !rec.el.paused) rec.el.pause();
  }
  sweepElements(wanted);
}

function loop() {
  if (!S.playing) return;
  const dur = projectDuration();
  const now = performance.now();
  let t = time0 + (now - wall0) / 1000;
  if (t >= dur) {
    if (S.loop) { startAt(0); return; }
    t = dur;
    S.time = t;
    updateElements(t);
    renderFn?.(t);
    emit('time', t);
    pause();
    endFn?.();
    return;
  }
  S.time = t;
  updateElements(t);
  renderFn?.(t);
  emit('time', t);
  raf = requestAnimationFrame(loop);
}

function startAt(t) {
  wall0 = performance.now();
  time0 = t;
  S.time = t;
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
}

export function play() {
  if (S.playing) return;
  initAudio();
  AudioBus.ctx?.resume?.();
  const dur = projectDuration();
  if (S.time >= dur - 0.03) S.time = 0;
  S.playing = true;
  updateElements(S.time);
  startAt(S.time);
  emit('play', true);
}

export function pause() {
  if (!S.playing) return;
  S.playing = false;
  cancelAnimationFrame(raf);
  for (const [, rec] of allElements()) { if (rec.el.pause && !rec.el.paused) rec.el.pause(); }
  emit('play', false);
}

export function toggle() { S.playing ? pause() : play(); }

export function seek(t) {
  S.time = clamp(t, 0, Math.max(0, projectDuration()));
  if (S.playing) startAt(S.time);
  updateElements(S.time);
  renderFn?.(S.time);
  emit('time', S.time);
}

export function seekEnd() {
  seek(projectDuration());
}
