/**
 * Exportação rápida com WebCodecs: renderiza quadro a quadro (sem tempo real),
 * mixa o áudio offline e empacota em MP4 (H.264 + AAC) ou WebM (VP9/VP8 + Opus).
 */
import { S, contentDuration, effectiveTrack, crossfadeMul } from './state.js';
import { renderFrameFit, sourceTime } from './render.js';
import { assets, elementFor } from './media.js';
import { getMediaRow } from './db.js';
import { WebMWriter } from './webm.js';
import { MP4Writer } from './mp4.js';
import { pause } from './playback.js';
import { volumeAt } from './keyframes.js';
import { clamp } from './util.js';

const SR = 48000;
const AUDIO_FRAME = 960; // 20 ms

let decodeCtx = null;
const getDecodeCtx = () => (decodeCtx ||= new OfflineAudioContext(2, 128, SR));

const sleep = (ms = 0) => new Promise((r) => setTimeout(r, ms));

export function fastExportSupported() {
  return typeof window.VideoEncoder !== 'undefined' && typeof window.AudioEncoder !== 'undefined';
}

/* ------------------------------- codecs ------------------------------- */

// Levels 4.2 antes de 4.0 para aceitar 1080×1920/60; o encoder escolhe o que suporta.
const VIDEO_CODECS = {
  mp4: [
    { codec: 'avc1.64002a' }, { codec: 'avc1.4d002a' },
    { codec: 'avc1.640028' }, { codec: 'avc1.4d0028' }, { codec: 'avc1.420028' },
    { codec: 'avc1.640033' }, { codec: 'avc1.640032' },
  ],
  webm: [
    { codec: 'vp09.00.10.08', webm: 'V_VP9' },
    { codec: 'vp8', webm: 'V_VP8' },
  ],
};

const AUDIO_CODECS = {
  mp4: { codec: 'mp4a.40.2', webm: 'A_OPUS', frameSamples: 1024 },
  webm: { codec: 'opus', webm: 'A_OPUS', frameSamples: 960 },
};

async function pickVideoCodec(W, H, fps, bitrate, format) {
  for (const c of VIDEO_CODECS[format] || VIDEO_CODECS.webm) {
    const config = { codec: c.codec, width: W, height: H, bitrate, framerate: fps };
    if (format === 'mp4') config.avc = { format: 'avc' };
    try {
      const s = await VideoEncoder.isConfigSupported(config);
      if (s.supported) return { ...c, config };
    } catch { }
  }
  return null;
}

async function audioSupported(kind) {
  if (typeof window.AudioEncoder === 'undefined') return false;
  try {
    const s = await AudioEncoder.isConfigSupported({
      codec: AUDIO_CODECS[kind].codec,
      sampleRate: SR,
      numberOfChannels: 2,
      bitrate: 128000,
    });
    return !!s.supported;
  } catch { return false; }
}

/** Probes para a interface: quais formatos rápidos este navegador consegue gerar. */
export async function exportFormatsSupport() {
  if (!fastExportSupported()) return { mp4: false, webm: false };
  const [mp4, webm, aac, opus] = await Promise.all([
    pickVideoCodec(1280, 720, 30, 4e6, 'mp4').then(Boolean).catch(() => false),
    pickVideoCodec(1280, 720, 30, 4e6, 'webm').then(Boolean).catch(() => false),
    audioSupported('mp4'),
    audioSupported('webm'),
  ]);
  return { mp4: mp4 && aac, webm: webm && opus, aac, opus };
}

function opusHead(channels = 2, rate = SR) {
  const b = new Uint8Array(19);
  b.set([0x4f, 0x70, 0x75, 0x73, 0x48, 0x65, 0x61, 0x64], 0); // OpusHead
  b[8] = 1; // versão
  b[9] = channels;
  const skip = 312;
  b[10] = skip & 0xff; b[11] = (skip >> 8) & 0xff;
  b[12] = rate & 0xff; b[13] = (rate >> 8) & 0xff;
  b[14] = (rate >> 16) & 0xff; b[15] = (rate >> 24) & 0xff;
  // ganho 0, family 0
  return b;
}

/* --------------------------- áudio offline --------------------------- */

const decodeCache = new Map();

async function decodeAsset(asset) {
  if (!asset) return null;
  if (decodeCache.has(asset.id)) return decodeCache.get(asset.id);
  const job = (async () => {
    try {
      let ab = null;
      const row = await getMediaRow(asset.id).catch(() => null);
      if (row?.blob) ab = await row.blob.arrayBuffer();
      if (!ab && (asset.remote || /^https?:/.test(asset.url || ''))) {
        const r = await fetch(asset.url);
        if (r.ok) ab = await r.arrayBuffer();
      }
      if (!ab || !ab.byteLength) return null;
      return await getDecodeCtx().decodeAudioData(ab.slice(0));
    } catch (e) {
      if (asset.kind === 'audio') console.warn('faixa de áudio não decodificada:', asset.name, e.message);
      else console.debug('sem áudio decodificável em', asset.name);
      return null;
    }
  })();
  decodeCache.set(asset.id, job);
  return job;
}

/** Mixa a parte do clipe que cai no bloco [off, off+n) de amostras em L/R. */
function mixInto(L, R, clip, volFn, buf, off, n) {
  const clipEnd = clip.start + clip.dur;
  const clipStart = Math.max(0, clip.start);
  if (clipEnd <= clipStart) return false;
  const baseVol = (clip.audio?.volume ?? 1) * (clip.audio?.muted ? 0 : 1);
  const volKeys = clip.keys?.['audio.volume']?.length ? clip.keys['audio.volume'] : null;
  if (baseVol <= 0.0005 && !volKeys) return false;

  const speed = clip.speed || 1;
  const srcDur = buf.duration;
  const chs = buf.numberOfChannels;
  const dL = buf.getChannelData(0);
  const dR = chs > 1 ? buf.getChannelData(1) : dL;
  const rate = buf.sampleRate;
  const fadeIn = clip.audio?.fadeIn > 0 ? clip.audio.fadeIn : 0;
  const fadeOut = clip.audio?.fadeOut > 0 ? clip.audio.fadeOut : 0;
  const aIn = clip.anim?.fadeIn > 0 ? clip.anim.fadeIn : 0;
  const aOut = clip.anim?.fadeOut > 0 ? clip.anim.fadeOut : 0;

  const s0 = Math.max(off, Math.floor(clipStart * SR));
  const s1 = Math.min(off + n, Math.ceil(clipEnd * SR));
  if (s1 <= s0) return false;

  for (let abs = s0; abs < s1; abs++) {
    const t = abs / SR;
    const local = t - clip.start;
    const src = clip.reverse
      ? clip.trimIn + (clip.dur - local) * speed
      : clip.trimIn + local * speed;
    if (src < 0) continue;
    if (src >= srcDur) { if (!clip.reverse) break; else continue; }
    let g = (volKeys ? volumeAt(clip, local) : baseVol) * volFn(t);
    if (fadeIn) g *= clamp(local / fadeIn, 0, 1);
    if (fadeOut) g *= clamp((clip.dur - local) / fadeOut, 0, 1);
    if (aIn) g *= clamp(local / aIn, 0, 1);
    if (aOut) g *= clamp((clip.dur - local) / aOut, 0, 1);

    const idx = src * rate;
    const i0 = Math.floor(idx);
    const i1 = Math.min(dL.length - 1, i0 + 1);
    const fr = idx - i0;
    const k = abs - off;
    L[k] += (dL[i0] + (dL[i1] - dL[i0]) * fr) * g;
    R[k] += (dR[i0] + (dR[i1] - dR[i0]) * fr) * g;
  }
  return true;
}

/** Coleta clipes de áudio/vídeo (inclusive dentro de compostos) com volumes efetivos. */
async function collectAudioJobs(dur) {
  const jobs = [];
  let failed = 0;
  const walk = async (tracks, clips, volFn) => {
    for (const raw of tracks) {
      if (raw.type === 'filter') continue;
      const track = effectiveTrack(raw, tracks);
      if (track.hidden || track.muted) continue;
      const tv = track.volume;
      const tclips = clips.filter((c) => c.trackId === raw.id).sort((a, b) => a.start - b.start);
      for (const c of tclips) {
        if (c.type === 'compound') {
          const cf = c.audio || {};
          const vol = (t) => {
            const local = t - c.start;
            let v = volFn(t) * tv * (cf.muted ? 0 : volumeAt(c, local));
            if (cf.fadeIn > 0) v *= clamp(local / cf.fadeIn, 0, 1);
            if (cf.fadeOut > 0) v *= clamp((c.dur - local) / cf.fadeOut, 0, 1);
            return v;
          };
          await walk(c.sub?.tracks || [], c.sub?.clips || [], vol);
          continue;
        }
        if (!c.assetId || (c.type !== 'audio' && c.type !== 'video')) continue;
        if (c.start + c.dur <= 0 || c.start >= dur) continue;
        const asset = assets.get(c.assetId);
        if (!asset) continue;
        const buf = await decodeAsset(asset);
        if (!buf) { if (asset.kind === 'audio') failed++; continue; }
        if (c.audio?.muted) continue;
        if ((c.audio?.volume ?? 1) * tv <= 0.0005 && !c.keys?.['audio.volume']?.length) continue;
        jobs.push({ clip: c, vol: (t) => volFn(t) * tv * crossfadeMul(c, t, tclips), buf });
      }
    }
  };
  await walk(S.project.tracks, S.project.clips, () => 1);
  return { jobs, failed };
}

/**
 * Pré-renderiza o áudio da timeline inteira em 48 kHz estéreo.
 * Usado pela transcrição automática (Whisper) e por diagnósticos.
 */
export async function renderAudioMix(dur = contentDuration(), onProgress = () => {}) {
  const total = Math.max(1, Math.ceil(dur * SR));
  const { jobs } = await collectAudioJobs(dur);
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const BLOCK = SR;
  try {
    for (let off = 0; off < total; off += BLOCK) {
      const nb = Math.min(BLOCK, total - off);
      for (const j of jobs) mixInto(left.subarray(off, off + nb), right.subarray(off, off + nb), j.clip, j.vol, j.buf, off, nb);
      onProgress(Math.min(1, (off + nb) / total));
    }
  } finally {
    decodeCache.clear();
  }
  return { sampleRate: SR, length: total, left, right };
}

async function encodeAudioTrack(dur, onProgress, isCancelled, kind = 'webm') {
  try {
    return await encodeAudioTrackInner(dur, onProgress, isCancelled, kind);
  } finally {
    decodeCache.clear(); // libera as fontes decodificadas (RAM)
  }
}

async function encodeAudioTrackInner(dur, onProgress, isCancelled, kind = 'webm') {
  const spec = AUDIO_CODECS[kind];
  if (!(await audioSupported(kind))) return null;

  // decodifica as fontes uma vez; a mixagem é feita em blocos para não
  // manter a trilha inteira na memória (importante em projetos longos).
  const { jobs, failed } = await collectAudioJobs(dur);
  if (!jobs.length) {
    if (failed) console.warn(`${failed} clipe(s) de áudio sem faixa decodificável — exportando sem eles`);
    return null;
  }

  const blocks = [];
  let codecPrivate = null;
  let encErr = null;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      if (!codecPrivate && meta?.decoderConfig?.description) {
        const d = meta.decoderConfig.description;
        codecPrivate = d instanceof ArrayBuffer ? new Uint8Array(d.slice(0)) : new Uint8Array(d);
      }
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      blocks.push({ ts: chunk.timestamp, data });
    },
    error: (e) => { encErr = e; },
  });
  enc.configure({ codec: spec.codec, sampleRate: SR, numberOfChannels: 2, bitrate: 128000 });

  const total = Math.max(1, Math.ceil(dur * SR));
  const BLOCK = SR; // 1 segundo por vez
  const L = new Float32Array(BLOCK);
  const R = new Float32Array(BLOCK);

  for (let off = 0; off < total; off += BLOCK) {
    if (isCancelled()) { try { enc.close(); } catch { } return null; }
    if (encErr) throw encErr;
    const nb = Math.min(BLOCK, total - off);
    L.fill(0, 0, nb);
    R.fill(0, 0, nb);
    for (const j of jobs) mixInto(L, R, j.clip, j.vol, j.buf, off, nb);

    for (let k = 0; k < nb; k += AUDIO_FRAME) {
      const n = Math.min(AUDIO_FRAME, nb - k);
      const planar = new Float32Array(n * 2);
      for (let i = 0; i < n; i++) {
        planar[i] = clamp(L[k + i], -1, 1);
        planar[n + i] = clamp(R[k + i], -1, 1);
      }
      const ad = new AudioData({
        format: 'f32-planar',
        sampleRate: SR,
        numberOfFrames: n,
        numberOfChannels: 2,
        timestamp: Math.round(((off + k) / SR) * 1e6),
        data: planar,
      });
      enc.encode(ad);
      ad.close();
      if (encErr) throw encErr;
      if (enc.encodeQueueSize > 24) await sleep(1);
      if (isCancelled()) { try { enc.close(); } catch { } return null; }
    }
    onProgress?.(Math.min(1, (off + nb) / total));
  }
  await enc.flush();
  try { enc.close(); } catch { }
  if (encErr) throw encErr;
  if (!blocks.length) return null;
  return { blocks, codecPrivate, sampleRate: SR, channels: 2, codec: spec.codec, frameSamples: spec.frameSamples };
}

/* -------------------------- mídia / frames -------------------------- */

async function prepareClips() {
  const jobs = [];
  const walk = (tracks, clips) => {
    for (const raw of tracks) {
      if (raw.type === 'filter') continue;
      const track = effectiveTrack(raw, tracks);
      if (track.hidden) continue;
      for (const c of clips) {
        if (c.trackId !== raw.id) continue;
        if (c.type === 'compound') { walk(c.sub?.tracks || [], c.sub?.clips || []); continue; }
        if (!c.assetId || c.type === 'audio') continue;
        const asset = assets.get(c.assetId);
        if (!asset) continue;
        const rec = elementFor(c);
        if (!rec) continue;
        const el = rec.el;
        if (el.pause && !el.paused) el.pause();
        if (asset.kind === 'image') {
          if (el.decode) jobs.push(el.decode().catch(() => { }));
        } else if (asset.kind === 'video') {
          if (el.readyState < 1) {
            jobs.push(new Promise((res) => {
              const done = () => { el.removeEventListener('loadedmetadata', done); res(); };
              el.addEventListener('loadedmetadata', done);
              setTimeout(done, 6000);
            }));
          }
        }
      }
    }
  };
  walk(S.project.tracks, S.project.clips);
  await Promise.all(jobs);
}

/**
 * Espera o seek terminar e o novo frame ser apresentado.
 * O evento `seeked` chega antes de o frame estar pintado no elemento,
 * então desenhar logo em seguida podia repetir o frame anterior
 * (mais visível em vídeos após crossfade).
 */
function seekVideo(el, target, tries = 0) {
  return new Promise((res) => {
    let done = false;
    const fin = () => { if (done) return; done = true; el.removeEventListener('seeked', fin); res(); };
    el.addEventListener('seeked', fin, { once: true });
    try { el.currentTime = Math.max(0, target); } catch { fin(); }
    setTimeout(fin, 2000);
  }).then(() => {
    // confirma que o frame do tempo pedido está pronto
    const drift = Math.abs((el.currentTime || 0) - Math.max(0, target));
    if (drift > 0.05 && tries < 2) return seekVideo(el, target, tries + 1);
    return new Promise((res) => {
      if (typeof el.requestVideoFrameCallback !== 'function') return res();
      const to = setTimeout(res, 150);
      el.requestVideoFrameCallback(() => { clearTimeout(to); res(); });
    });
  });
}

async function seekVideos(t) {
  const jobs = [];
  const walk = (tracks, clips) => {
    for (const raw of tracks) {
      if (raw.type === 'filter') continue;
      const track = effectiveTrack(raw, tracks);
      if (track.hidden) continue;
      for (const c of clips) {
        if (c.trackId !== raw.id) continue;
        if (c.type === 'compound') { walk(c.sub?.tracks || [], c.sub?.clips || []); continue; }
        if (c.type !== 'video' || !c.assetId) continue;
        if (t < c.start || t >= c.start + c.dur) continue;
        const rec = elementFor(c);
        const el = rec?.el;
        if (!el) continue;
        const target = sourceTime(c, t);
        if (Math.abs((el.currentTime || 0) - target) < 0.002) continue;
        jobs.push(seekVideo(el, target));
      }
    }
  };
  walk(S.project.tracks, S.project.clips);
  if (jobs.length) await Promise.all(jobs);
}

/* ------------------------------ export ------------------------------ */

export async function exportFast(opts, onProgress = () => { }, isCancelled = () => false) {
  const p = S.project;
  const dur = contentDuration();
  if (dur <= 0.05) throw new Error('A timeline está vazia — adicione algum clipe antes de exportar.');
  if (!fastExportSupported()) throw new Error('Este navegador não tem WebCodecs. Use o modo tempo real.');

  const W = Math.max(16, Math.round(opts.width || p.width));
  const H = Math.max(16, Math.round(opts.height || p.height));
  const fps = Math.max(1, Math.round(opts.fps || p.fps || 30));
  const bitrate = Math.max(500000, Math.round(opts.bitrate || 8e6));

  pause();
  onProgress(0.01);
  await prepareClips();
  if (isCancelled()) return null;

  const format = opts.format === 'webm' ? 'webm' : 'mp4';
  const codec = await pickVideoCodec(W, H, fps, bitrate, format);
  if (!codec) {
    throw new Error(format === 'mp4'
      ? 'Este navegador não consegue codificar H.264 nesta resolução — exporte em WebM.'
      : 'O navegador não suporta codificar VP9/VP8 nesta resolução.');
  }

  let audio = null;
  if (opts.audio !== false) {
    if (format === 'mp4' && !(await audioSupported('mp4'))) {
      throw new Error('O codificador AAC não está disponível neste navegador. Escolha o formato WebM para exportar com áudio.');
    }
    try {
      audio = await encodeAudioTrack(dur, (f) => onProgress(0.02 + f * 0.18), isCancelled, format);
    } catch (e) {
      console.warn('mixagem offline falhou, seguindo sem áudio', e);
      audio = null;
    }
  }
  if (isCancelled()) return null;

  const muxer = format === 'mp4'
    ? new MP4Writer({
      video: { width: W, height: H, fps },
      audio: audio ? {
        sampleRate: audio.sampleRate,
        channels: audio.channels,
        bitrate: 128000,
        frameSamples: audio.frameSamples,
        description: audio.codecPrivate,
      } : null,
      durationMs: Math.round(dur * 1000),
    })
    : new WebMWriter({
      video: { codec: codec.webm, width: W, height: H, fps },
      audio: audio ? {
        sampleRate: audio.sampleRate,
        channels: audio.channels,
        codecPrivate: audio.codecPrivate || opusHead(),
      } : null,
      durationMs: Math.round(dur * 1000),
    });

  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });

  const total = Math.max(1, Math.ceil(dur * fps));
  const keyEvery = Math.max(1, Math.round(fps * 2));
  const audioBlocks = audio?.blocks || [];
  let ai = 0;
  const flushAudioUntil = (tsUs) => {
    while (ai < audioBlocks.length && audioBlocks[ai].ts <= tsUs) {
      const b = audioBlocks[ai++];
      muxer.addAudio(b.ts / 1000, b.data);
    }
  };

  let encErr = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => {
      try {
        if (format === 'mp4' && meta?.decoderConfig?.description) muxer.setVideoConfig(meta.decoderConfig.description);
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        flushAudioUntil(chunk.timestamp);
        muxer.addVideo(chunk.timestamp / 1000, data, chunk.type === 'key');
      } catch (e) { encErr = e; }
    },
    error: (e) => { encErr = e; },
  });

  try {
    encoder.configure({
      ...codec.config,
      bitrate,
      framerate: fps,
      latencyMode: 'quality',
    });
  } catch (e) {
    throw new Error('Falha ao configurar o codificador: ' + e.message);
  }

  try {
    for (let i = 0; i < total; i++) {
      if (isCancelled()) { try { encoder.close(); } catch { } return null; }
      if (encErr) throw encErr;
      const t = i / fps;
      await seekVideos(t);
      try { renderFrameFit(ctx, W, H, t); } catch (e) { console.warn('frame falhou', t, e); }

      const frame = new VideoFrame(canvas, {
        timestamp: Math.round((i * 1e6) / fps),
        duration: Math.round(1e6 / fps),
      });
      encoder.encode(frame, { keyFrame: i % keyEvery === 0 });
      frame.close();

      while (encoder.encodeQueueSize > 4) await sleep(1);
      if (i % 4 === 0) {
        onProgress(0.2 + (i / total) * 0.8);
        await sleep(0);
      }
    }

    await encoder.flush();
    if (encErr) throw encErr;
    try { encoder.close(); } catch { }
  } finally {
    try { if (encoder.state !== 'closed') encoder.close(); } catch { }
  }

  while (ai < audioBlocks.length) {
    const b = audioBlocks[ai++];
    muxer.addAudio(b.ts / 1000, b.data);
  }
  onProgress(1);
  return muxer.finalize();
}
