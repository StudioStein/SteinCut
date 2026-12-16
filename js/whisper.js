/**
 * Transcrição local com Whisper no navegador (browser-whisper + Transformers.js).
 *
 * O runtime e os pesos são baixados sob demanda na primeira transcrição e
 * ficam cacheados no navegador (OPFS), então o app continua leve e depois
 * funciona offline. Nada de áudio sai do dispositivo.
 */
import { contentDuration } from './state.js';
import { renderAudioMix } from './fastexport.js';

// CDNs tentados em ordem (o primeiro que carregar vale para a sessão).
export const WHISPER_CDNS = [
  'https://cdn.jsdelivr.net/npm/browser-whisper@2.0.0/+esm',
  'https://esm.sh/browser-whisper@2.0.0',
];

export const WHISPER_MODELS = [
  { id: 'whisper-tiny', label: 'Tiny · ~120 MB · rápido' },
  { id: 'whisper-base', label: 'Base · ~206 MB · melhor texto' },
  { id: 'whisper-small', label: 'Small · ~586 MB · mais preciso' },
];

export const WHISPER_LANGS = [
  { id: '', label: 'Detectar idioma' },
  { id: 'pt', label: 'Português' },
  { id: 'en', label: 'English' },
  { id: 'es', label: 'Español' },
];

let modPromise = null;
/** Carrega o módulo browser-whisper do primeiro CDN que responder. */
export function loadWhisperLib() {
  modPromise ||= (async () => {
    let lastErr = null;
    for (const url of WHISPER_CDNS) {
      try {
        const mod = await import(/* @vite-ignore */ url);
        if (mod?.BrowserWhisper) return mod;
        lastErr = new Error('BrowserWhisper ausente em ' + url);
      } catch (e) {
        lastErr = e;
      }
    }
    modPromise = null;
    throw lastErr || new Error('browser-whisper indisponível');
  })();
  return modPromise;
}

let instance = null;
let instanceModel = '';
/** Instância única (o modelo carregado é reaproveitado). */
export async function getWhisper(model = 'whisper-tiny') {
  const { BrowserWhisper } = await loadWhisperLib();
  if (instance && instanceModel === model) return instance;
  try { instance?.dispose?.(); } catch { }
  instance = new BrowserWhisper({ model });
  instanceModel = model;
  return instance;
}
export function disposeWhisper() {
  try { instance?.dispose?.(); } catch { }
  instance = null;
  instanceModel = '';
}

/** 48 kHz estéreo → 16 kHz mono (o que o Whisper espera). */
function toMono16k({ left, right, sampleRate, length }) {
  const ratio = sampleRate / 16000;
  const n = Math.floor(length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const i1 = Math.min(length - 1, i0 + 1);
    const fr = x - i0;
    const l = left[i0] + (left[i1] - left[i0]) * fr;
    const r = right[i0] + (right[i1] - right[i0]) * fr;
    out[i] = (l + r) / 2;
  }
  return out;
}

/** WAV mono 16-bit (fallback quando a biblioteca não expõe transcribePCM). */
function pcmToWav(samples, sr) {
  const len = samples.length;
  const buf = new ArrayBuffer(44 + len * 2);
  const dv = new DataView(buf);
  const ws = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
  ws(0, 'RIFF'); dv.setUint32(4, 36 + len * 2, true); ws(8, 'WAVEfmt ');
  dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sr, true); dv.setUint32(28, sr * 2, true);
  dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); ws(36, 'data');
  dv.setUint32(40, len * 2, true);
  let o = 44;
  for (let i = 0; i < len; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    dv.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    o += 2;
  }
  return new File([buf], 'timeline.wav', { type: 'audio/wav' });
}

const normalizeSegments = (segments) => (segments || [])
  .map((s) => ({
    start: Math.max(0, s.start || 0),
    end: Math.max(0, s.end || 0),
    text: String(s.text || '').trim(),
  }))
  .filter((s) => s.text);

/**
 * Transcreve o áudio da timeline inteira.
 * O áudio de todos os clipes (inclusive dentro de compostos) é pré-renderizado,
 * reduzido a 16 kHz mono e enviado ao Whisper.
 */
export async function transcribeProject({ model = 'whisper-tiny', language = '', onProgress, onSegment, signal } = {}) {
  const dur = contentDuration();
  if (dur <= 0.05) throw new Error('A timeline está vazia — adicione áudio ou vídeo antes de transcrever.');
  onProgress?.({ stage: 'mixing', progress: 0 });
  const mix = await renderAudioMix(dur, (p) => onProgress?.({ stage: 'mixing', progress: p * 0.15 }));
  onProgress?.({ stage: 'mixing', progress: 0.15 });
  const pcm = toMono16k(mix);
  const whisper = await getWhisper(model);
  const opts = {
    onProgress: (p) => onProgress?.({ stage: p?.stage || 'transcribing', progress: 0.15 + (p?.progress || 0) * 0.85 }),
  };
  if (language) opts.language = language;
  if (onSegment) opts.onSegment = (s) => onSegment({ start: s.start || 0, end: s.end || 0, text: String(s.text || '').trim() });
  const stream = typeof whisper.transcribePCM === 'function'
    ? whisper.transcribePCM(pcm, opts)
    : whisper.transcribe(pcmToWav(pcm, 16000), opts);
  if (signal) {
    if (signal.aborted) { try { stream.cancel(); } catch { } }
    else signal.addEventListener('abort', () => { try { stream.cancel(); } catch { } }, { once: true });
  }
  return normalizeSegments(await stream.collect());
}
