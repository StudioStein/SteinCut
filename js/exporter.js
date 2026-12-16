import { S, contentDuration } from './state.js';
import { renderFrameFit } from './render.js';
import { initAudio, AudioBus, play, pause, seek } from './playback.js';

export function frameBlob(w, h) {
  const p = S.project;
  const W = w || p.width, H = h || p.height;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  renderFrameFit(c.getContext('2d'), W, H, S.time);
  return new Promise((r) => c.toBlob(r, 'image/png'));
}

export async function exportVideo(opts, onProgress, isCancelled) {
  const p = S.project;
  const W = Math.round(opts.width || p.width);
  const H = Math.round(opts.height || p.height);
  const fps = Math.round(opts.fps || p.fps || 30);
  const bitrate = opts.bitrate || 8000000;
  const dur = contentDuration();
  if (dur <= 0.05) throw new Error('A timeline está vazia — adicione algum clipe antes de exportar.');

  pause();
  seek(0);
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false });
  renderFrameFit(ctx, W, H, 0);

  const stream = canvas.captureStream(fps);
  initAudio();
  try { await AudioBus.ctx?.resume?.(); } catch { }
  if (opts.audio !== false && AudioBus.rec) {
    const t = AudioBus.rec.stream.getAudioTracks()[0];
    if (t) stream.addTrack(t);
  }
  // silencia monitoração nas caixas durante a gravação (o áudio continua indo para o WebM)
  const mon = AudioBus.speakers?.gain;
  if (mon) mon.value = 0;

  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  const mime = candidates.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
  let rec;
  try {
    rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: bitrate } : { videoBitsPerSecond: bitrate });
  } catch (e) {
    throw new Error('MediaRecorder indisponível neste navegador (' + e.message + ')');
  }
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  const stopped = new Promise((r) => { rec.onstop = r; });

  rec.start(200);
  play();

  let cancelled = false;
  await new Promise((resolve) => {
    const loop = () => {
      if (isCancelled?.()) { cancelled = true; resolve(); return; }
      const t = Math.min(S.time, dur);
      try { renderFrameFit(ctx, W, H, t); } catch (e) { console.warn(e); }
      onProgress?.(Math.min(1, t / dur));
      if (t >= dur - 0.001) { resolve(); return; }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  });

  pause();
  await new Promise((r) => setTimeout(r, 300));
  if (rec.state !== 'inactive') rec.stop();
  await stopped;
  for (const track of stream.getTracks()) { try { track.stop(); } catch { } }
  if (mon) mon.value = 1;
  onProgress?.(1);
  if (cancelled) return null;
  return new Blob(chunks, { type: (mime || 'video/webm').split(';')[0] });
}
