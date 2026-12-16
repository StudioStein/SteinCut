/**
 * Muxer WebM minimalista (VP8/VP9 + Opus), sem dependências.
 * Usa Segmento de tamanho desconhecido (estilo "live"), que Chrome/VLC/ffmpeg
 * reproduzem normalmente. Inclui Duration e CodecPrivate do Opus.
 */

const te = new TextEncoder();

const concat = (arr) => {
  const list = arr.filter(Boolean);
  let len = 0;
  for (const p of list) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of list) { out.set(p, off); off += p.length; }
  return out;
};

function idBytes(id) {
  if (id < 0x100) return Uint8Array.of(id);
  if (id < 0x10000) return Uint8Array.of(id >> 8, id & 0xff);
  if (id < 0x1000000) return Uint8Array.of((id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff);
  return Uint8Array.of((id >>> 24) & 0xff, (id >> 16) & 0xff, (id >> 8) & 0xff, id & 0xff);
}

function sizeBytes(value) {
  if (value < 0x7f) return Uint8Array.of(0x80 | value);
  if (value < 0x3fff) return Uint8Array.of(0x40 | (value >> 8), value & 0xff);
  if (value < 0x1fffff) return Uint8Array.of(0x20 | (value >> 16), (value >> 8) & 0xff, value & 0xff);
  if (value < 0x0fffffff) {
    return Uint8Array.of(0x10 | (value >> 24), (value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff);
  }
  const out = new Uint8Array(8);
  out[0] = 0x01;
  let v = value;
  for (let i = 7; i >= 1; i--) { out[i] = v % 256; v = Math.floor(v / 256); }
  return out;
}

function uintBytes(value) {
  value = Math.max(0, Math.floor(value));
  const out = [];
  do { out.unshift(value & 0xff); value = Math.floor(value / 256); } while (value > 0);
  return Uint8Array.from(out);
}

const el = (id, payload) => {
  const idb = idBytes(id);
  const sz = sizeBytes(payload.length);
  const out = new Uint8Array(idb.length + sz.length + payload.length);
  out.set(idb, 0);
  out.set(sz, idb.length);
  out.set(payload, idb.length + sz.length);
  return out;
};

const uint = (id, v) => el(id, uintBytes(v));
const str = (id, s) => el(id, te.encode(s));
const bin = (id, bytes) => el(id, bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));
const f64 = (id, v) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v, false);
  return el(id, b);
};
const f32 = (id, v) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, v, false);
  return el(id, b);
};

const ID = {
  EBML: 0x1A45DFA3, Segment: 0x18538067,
  Info: 0x1549A966, TimestampScale: 0x2AD7B1, MuxingApp: 0x4D80, WritingApp: 0x5741, Duration: 0x4489,
  Tracks: 0x1654AE6B, TrackEntry: 0xAE, TrackNumber: 0xD7, TrackUID: 0x73C5, TrackType: 0x83,
  CodecID: 0x86, CodecPrivate: 0x63A2, CodecDelay: 0x56AA, SeekPreRoll: 0x56BB,
  DefaultDuration: 0x23E383, FlagLacing: 0x9C,
  Video: 0xE0, PixelWidth: 0xB0, PixelHeight: 0xBA,
  Audio: 0xE1, SamplingFrequency: 0xB5, Channels: 0x9F,
  Cluster: 0x1F43B675, Timecode: 0xE7, SimpleBlock: 0xA3,
};

/** Extrai pre-skip do OpusHead. */
function opusPreSkip(desc) {
  try {
    const d = desc instanceof Uint8Array ? desc : new Uint8Array(desc);
    if (d.length >= 12 && String.fromCharCode(d[0], d[1], d[2], d[3], d[4], d[5], d[6], d[7]) === 'OpusHead') {
      return d[10] | (d[11] << 8);
    }
  } catch { }
  return 312;
}

export class WebMWriter {
  /**
   * @param {{video?:{codec:string,width:number,height:number,fps:number},
   *          audio?:{sampleRate:number,channels:number,codecPrivate?:ArrayBuffer|Uint8Array},
   *          durationMs?:number}} opts
   */
  constructor(opts = {}) {
    this.video = opts.video || null;
    this.audio = opts.audio || null;
    this.durationMs = opts.durationMs;
    this.parts = [];
    this.cluster = null;
    this.lastTs = -1;
    this._header();
  }

  _header() {
    this.parts.push(el(ID.EBML, concat([
      uint(0x4286, 1), uint(0x42F7, 1), uint(0x42F2, 4), uint(0x42F3, 8),
      str(0x4282, 'webm'), uint(0x4287, 2), uint(0x4285, 2),
    ])));

    // Segmento com tamanho desconhecido
    this.parts.push(idBytes(ID.Segment), Uint8Array.of(1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff));

    const info = [
      uint(ID.TimestampScale, 1000000),
      str(ID.MuxingApp, 'SteinCut'),
      str(ID.WritingApp, 'SteinCut'),
    ];
    if (Number.isFinite(this.durationMs) && this.durationMs > 0) info.push(f64(ID.Duration, this.durationMs));
    this.parts.push(el(ID.Info, concat(info)));

    const tracks = [];
    if (this.video) {
      const v = this.video;
      tracks.push(el(ID.TrackEntry, concat([
        uint(ID.TrackNumber, 1),
        uint(ID.TrackUID, 1),
        uint(ID.TrackType, 1),
        uint(ID.FlagLacing, 0),
        str(ID.CodecID, v.codec),
        uint(ID.DefaultDuration, Math.round(1e9 / (v.fps || 30))),
        el(ID.Video, concat([
          uint(ID.PixelWidth, v.width),
          uint(ID.PixelHeight, v.height),
        ])),
      ])));
    }
    if (this.audio) {
      const a = this.audio;
      const pre = a.codecPrivate ? opusPreSkip(a.codecPrivate) : 312;
      tracks.push(el(ID.TrackEntry, concat([
        uint(ID.TrackNumber, 2),
        uint(ID.TrackUID, 2),
        uint(ID.TrackType, 2),
        uint(ID.FlagLacing, 0),
        str(ID.CodecID, 'A_OPUS'),
        a.codecPrivate ? bin(ID.CodecPrivate, a.codecPrivate) : null,
        uint(ID.CodecDelay, Math.round((pre * 1e9) / (a.sampleRate || 48000))),
        uint(ID.SeekPreRoll, 80000000),
        el(ID.Audio, concat([
          f32(ID.SamplingFrequency, a.sampleRate || 48000),
          uint(ID.Channels, a.channels || 2),
        ])),
      ])));
    }
    this.parts.push(el(ID.Tracks, concat(tracks)));
  }

  addVideo(timestampMs, data, key) { this._block(1, timestampMs, !!key, data); }
  addAudio(timestampMs, data) { this._block(2, timestampMs, true, data); }

  _block(track, tsMs, key, data) {
    const ts = Math.max(0, Math.round(tsMs));
    if (!this.cluster || ts - this.cluster.start > 30000 || this.cluster.size > 4 * 1024 * 1024) {
      this._flushCluster();
      this.cluster = { start: ts, blocks: [], size: 0 };
    }
    if (ts < this.cluster.start) return; // não deveria acontecer (blocos ordenados)
    const rel = ts - this.cluster.start;
    if (rel > 0x7fff) { // intervalo grande: abre cluster novo
      this._flushCluster();
      this.cluster = { start: ts, blocks: [], size: 0 };
    }
    const rel2 = ts - this.cluster.start;
    const head = new Uint8Array(4);
    head[0] = 0x80 | track;
    head[1] = (rel2 >> 8) & 0xff;
    head[2] = rel2 & 0xff;
    head[3] = key ? 0x80 : 0x00;
    const payload = new Uint8Array(4 + data.length);
    payload.set(head, 0);
    payload.set(data, 4);
    const block = el(ID.SimpleBlock, payload);
    this.cluster.blocks.push(block);
    this.cluster.size += block.length;
    this.lastTs = ts;
  }

  _flushCluster() {
    if (!this.cluster) return;
    this.parts.push(el(ID.Cluster, concat([uint(ID.Timecode, this.cluster.start), ...this.cluster.blocks])));
    this.cluster = null;
  }

  finalize() {
    this._flushCluster();
    return new Blob(this.parts, { type: 'video/webm' });
  }
}
