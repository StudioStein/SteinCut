/**
 * Muxer MP4 (ISO BMFF) mínimo: H.264 (avc1) + AAC (mp4a), sem dependências.
 * Gera um arquivo não fragmentado com moov antes do mdat (fast start):
 * ftyp + moov + mdat. Cada amostra vira um chunk (stsc 1:1, stco por amostra).
 */

const cat = (parts) => {
  const list = parts.filter(Boolean);
  let len = 0;
  for (const p of list) len += p.length;
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of list) { out.set(p, off); off += p.length; }
  return out;
};

const u8 = (v) => Uint8Array.of(v & 0xff);
const u16 = (v) => Uint8Array.of((v >>> 8) & 0xff, v & 0xff);
const u32 = (v) => Uint8Array.of((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
const u64 = (v) => cat([u32(Math.floor(v / 0x100000000)), u32(v >>> 0)]);
const zeros = (n) => new Uint8Array(n);
const fourcc = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

const box = (type, ...parts) => {
  const payload = cat(parts);
  return cat([u32(8 + payload.length), fourcc(type), payload]);
};

const fullBox = (type, version, flags, ...parts) =>
  box(type, u8(version), u8((flags >>> 16) & 0xff), u8((flags >>> 8) & 0xff), u8(flags & 0xff), ...parts);

const MATRIX = cat([
  u32(0x00010000), u32(0), u32(0),
  u32(0), u32(0x00010000), u32(0),
  u32(0), u32(0), u32(0x40000000),
]);

/** Descritor MPEG-4 com tamanho "expandable". */
const descriptor = (tag, payload) => {
  const len = payload.length;
    let head;
  if (len < 0x80) head = u8(len);
  else if (len < 0x4000) head = cat([u8(0x80 | (len >> 7)), u8(len & 0x7f)]);
  else head = cat([u8(0x80 | (len >> 14)), u8(0x80 | ((len >> 7) & 0x7f)), u8(len & 0x7f)]);
  return cat([u8(tag), head, payload]);
};

const SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

export class MP4Writer {
  /**
   * @param {{video?:{width:number,height:number,fps:number},
   *          audio?:{sampleRate:number,channels:number,bitrate?:number,frameSamples?:number,description?:ArrayBuffer|Uint8Array},
   *          durationMs?:number}} opts
   */
  constructor(opts = {}) {
    this.video = opts.video || null;
    this.audio = opts.audio || null;
    this.durationMs = opts.durationMs || 0;
    this.videoDesc = this.video?.description ? this._u8(this.video.description) : null;
    this.audioDesc = this.audio?.description ? this._u8(this.audio.description) : null;
    this.videoSamples = [];
    this.audioSamples = [];
    this.order = [];
  }

  _u8(d) {
    if (!d) return null;
    return d instanceof Uint8Array ? d : new Uint8Array(d);
  }

  /** avcC vindo do VideoEncoder (metadata.decoderConfig.description). */
  setVideoConfig(description) {
    if (!this.videoDesc && description) this.videoDesc = this._u8(description);
  }

  setAudioConfig(description) {
    if (!this.audioDesc && description) this.audioDesc = this._u8(description);
  }

  addVideo(timestampMs, data, key) {
    const s = { tsUs: Math.max(0, Math.round(timestampMs * 1000)), data, key: !!key, offset: 0, t: 0, dur: 0 };
    this.videoSamples.push(s);
    this.order.push(s);
  }

  addAudio(timestampMs, data) {
    const s = { tsUs: Math.max(0, Math.round(timestampMs * 1000)), data, key: true, offset: 0, t: 0, dur: 0 };
    this.audioSamples.push(s);
    this.order.push(s);
  }

  _prepare(samples, timescale, defaultDur) {
    samples.sort((a, b) => a.tsUs - b.tsUs);
    for (const s of samples) s.t = Math.max(0, Math.round((s.tsUs * timescale) / 1e6));
    for (let i = 0; i < samples.length; i++) {
      const next = samples[i + 1];
      samples[i].dur = Math.max(1, next ? next.t - samples[i].t : defaultDur);
    }
  }

  _ftyp() {
    return box('ftyp', fourcc('isom'), u32(0x200), fourcc('isom'), fourcc('iso2'), fourcc('avc1'), fourcc('mp41'));
  }

  _avcC() {
    const d = this.videoDesc;
    if (!d || !d.length) throw new Error('MP4: o navegador não forneceu a configuração do H.264 (avcC).');
    return d[0] === 1 ? d : cat([u8(1), d]);
  }

  _asc() {
    if (this.audioDesc && this.audioDesc.length) return this.audioDesc;
    const a = this.audio;
    const idx = SAMPLE_RATES.indexOf(a.sampleRate);
    const cfg = (2 << 11) | ((idx < 0 ? 3 : idx) << 7) | ((a.channels || 2) << 3);
    return Uint8Array.of((cfg >> 8) & 0xff, cfg & 0xff);
  }

  _esds() {
    const a = this.audio;
    const bitrate = Math.max(16000, a.bitrate || 128000);
    const dsi = descriptor(0x05, this._asc());
    const dcd = descriptor(0x04, cat([
      u8(0x40),      // AAC
      u8(0x15),      // audio stream
      u8(0), u8(0), u8(0), // bufferSizeDB
      u32(bitrate), u32(bitrate),
      dsi,
    ]));
    const sl = descriptor(0x06, u8(0x02));
    const es = descriptor(0x03, cat([u16(0), u8(0), dcd, sl]));
    return fullBox('esds', 0, 0, es);
  }

  _dinf() {
    return box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  }

  _avc1() {
    const v = this.video;
    return box('avc1',
      zeros(6), u16(1),
      zeros(16),
      u16(v.width), u16(v.height),
      u32(0x00480000), u32(0x00480000),
      u32(0),
      u16(1),
      zeros(32),
      u16(0x0018),
      u16(0xffff),
      box('avcC', this._avcC()),
    );
  }

  _mp4a() {
    const a = this.audio;
    const channels = Math.max(1, a.channels || 2);
    const rate = Math.round(a.sampleRate || 48000);
    return box('mp4a',
      zeros(6), u16(1),
      zeros(8),
      u16(channels), u16(16),
      u16(0), u16(0),
      u32(rate * 65536),
      this._esds(),
    );
  }

  _stblVideo() {
    const samples = this.videoSamples;
    const stts = [];
    for (const s of samples) {
      const last = stts[stts.length - 1];
      if (last && last.delta === s.dur) last.count++;
      else stts.push({ count: 1, delta: s.dur });
    }
    const sttsBox = fullBox('stts', 0, 0, u32(stts.length), ...stts.map((e) => cat([u32(e.count), u32(e.delta)])));
    const keys = [];
    samples.forEach((s, i) => { if (s.key) keys.push(i + 1); });
    const stss = keys.length && keys.length < samples.length
      ? fullBox('stss', 0, 0, u32(keys.length), ...keys.map((n) => u32(n)))
      : null;
    return cat([
      fullBox('stsd', 0, 0, u32(1), this._avc1()),
      sttsBox,
      stss,
      fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1)),
      fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length))),
      this._stco(samples),
    ]);
  }

  _stblAudio() {
    const samples = this.audioSamples;
    const stts = [];
    for (const s of samples) {
      const last = stts[stts.length - 1];
      if (last && last.delta === s.dur) last.count++;
      else stts.push({ count: 1, delta: s.dur });
    }
    return cat([
      fullBox('stsd', 0, 0, u32(1), this._mp4a()),
      fullBox('stts', 0, 0, u32(stts.length), ...stts.map((e) => cat([u32(e.count), u32(e.delta)]))),
      null,
      fullBox('stsc', 0, 0, u32(1), u32(1), u32(1), u32(1)),
      fullBox('stsz', 0, 0, u32(0), u32(samples.length), ...samples.map((s) => u32(s.data.length))),
      this._stco(samples),
    ]);
  }

  _stco(samples) {
    const useCo64 = this._co64 || samples.some((s) => s.offset > 0xffffffff);
    if (useCo64) return fullBox('co64', 0, 0, u32(samples.length), ...samples.map((s) => u64(s.offset)));
    return fullBox('stco', 0, 0, u32(samples.length), ...samples.map((s) => u32(s.offset)));
  }

  _trak({ id, kind, samples, timescale, mediaDur, movieDur, width = 0, height = 0, volume = 0, stbl }) {
    const tkhd = fullBox('tkhd', 0, 7,
      u32(0), u32(0),
      u32(id), u32(0),
      u32(movieDur),
      zeros(8),
      u16(0), u16(0),
      u16(volume), u16(0),
      MATRIX,
      u32(width * 65536), u32(height * 65536),
    );
    const mdhd = fullBox('mdhd', 0, 0,
      u32(0), u32(0),
      u32(timescale), u32(mediaDur),
      u16(0x55c4), u16(0),
    );
    const hdlr = fullBox('hdlr', 0, 0,
      u32(0), fourcc(kind), zeros(12),
      fourcc('SteinCut'), u8(0),
    );
    const minf = box('minf',
      kind === 'vide'
        ? fullBox('vmhd', 0, 1, u16(0), u16(0), u16(0), u16(0))
        : fullBox('smhd', 0, 0, u16(0), u16(0)),
      this._dinf(),
      box('stbl', stbl),
    );
    return box('trak', tkhd, box('mdia', mdhd, hdlr, minf));
  }

  finalize() {
    if (!this.video || !this.videoSamples.length) throw new Error('MP4: nenhum quadro de vídeo foi codificado.');
    const vts = Math.max(1000, Math.round((this.video.fps || 30) * 1000));
    this._prepare(this.videoSamples, vts, 1000);
    let ats = 0;
    if (this.audio && this.audioSamples.length) {
      ats = Math.max(1, Math.round(this.audio.sampleRate || 48000));
      const frame = Math.max(1, Math.round(this.audio.frameSamples || 1024));
      this._prepare(this.audioSamples, ats, frame);
    }

    const vLast = this.videoSamples[this.videoSamples.length - 1];
    const vEndMs = Math.round(((vLast.t + vLast.dur) / vts) * 1000);
    let aEndMs = 0;
    if (ats && this.audioSamples.length) {
      const aLast = this.audioSamples[this.audioSamples.length - 1];
      aEndMs = Math.round(((aLast.t + aLast.dur) / ats) * 1000);
    }
    const movieDur = Math.max(1, vEndMs, aEndMs, this.durationMs || 0);

    const payloadLen = this.order.reduce((n, s) => n + s.data.length, 0);
    const mdatHeader = payloadLen + 8 > 0xffffffff ? 16 : 8;
    const ftyp = this._ftyp();
    this._co64 = payloadLen + ftyp.length + 1024 * 1024 > 0xffffffff;

    const buildMoov = () => box('moov',
      fullBox('mvhd', 0, 0,
        u32(0), u32(0), u32(1000), u32(movieDur),
        u32(0x00010000), u16(0x0100), zeros(10),
        MATRIX, zeros(24), u32(3),
      ),
      this._trak({
        id: 1, kind: 'vide', samples: this.videoSamples,
        timescale: vts, mediaDur: vLast.t + vLast.dur, movieDur: vEndMs,
        width: this.video.width, height: this.video.height, volume: 0,
        stbl: this._stblVideo(),
      }),
      this.audio && this.audioSamples.length
        ? this._trak({
          id: 2, kind: 'soun', samples: this.audioSamples,
          timescale: ats, mediaDur: this.audioSamples[this.audioSamples.length - 1].t + this.audioSamples[this.audioSamples.length - 1].dur,
          movieDur: aEndMs, width: 0, height: 0, volume: 0x0100,
          stbl: this._stblAudio(),
        })
        : null,
    );

    // 1ª passada só para medir o tamanho do moov (offsets ainda zerados)
    let moov = buildMoov();
    const base = ftyp.length + moov.length + mdatHeader;
    let cursor = 0;
    for (const s of this.order) { s.offset = base + cursor; cursor += s.data.length; }
    moov = buildMoov(); // mesmas estruturas, offsets reais

    const mdatHead = mdatHeader === 8
      ? cat([u32(8 + payloadLen), fourcc('mdat')])
      : cat([u32(1), fourcc('mdat'), u64(payloadLen + 16)]);

    return new Blob([ftyp, moov, mdatHead, ...this.order.map((s) => s.data)], { type: 'video/mp4' });
  }
}
