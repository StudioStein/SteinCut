import { S, newClip, newTrack, snapshot, touch, select, projectDuration, addTrack, trackLocked, scopeTracks, scopeClips, selectedClips, trackById, shiftCompoundContent, clipsOf, removeClip } from './state.js';
import { assets, importFiles, importFromURL, removeAsset, kindOf } from './media.js';
import { h, icon, clamp, tc, fmtBytes, pickFile, esc, uid, download } from './util.js';
import { emit, on } from './bus.js';
import { seek } from './playback.js';
import { loadSettings, saveSettings, getFolderLink, putFolderLink } from './db.js';
import { FONTS } from './render.js';
import { transcribeProject, WHISPER_MODELS, WHISPER_LANGS } from './whisper.js';
import { searchSounds, previewURL, soundFileName, SOUND_SORTS } from './audiostock.js';
import { DEFAULT_PEXELS_KEY, DEFAULT_FREESOUND_KEY } from './keys.js';

let body;
let tab = 'media';
let settings = {};
let dictating = false;

export function initPanels() {
  body = document.getElementById('panelBody');
  settings = loadSettings();
  document.getElementById('panelTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (!b) return;
    tab = b.dataset.tab;
    for (const t of document.querySelectorAll('#panelTabs .tab')) t.classList.toggle('on', t.dataset.tab === tab);
    renderPanel();
  });
  // mantém o painel de transcrição em dia com edições feitas na timeline
  let trRaf = 0;
  on('project', () => {
    if (tab !== 'cc' || trRaf) return;
    if (document.activeElement?.closest?.('#panelBody textarea')) return;
    trRaf = requestAnimationFrame(() => { trRaf = 0; renderPanel(); });
  });
  renderPanel();
}

export function setPanelTab(t) {
  tab = t;
  for (const el of document.querySelectorAll('#panelTabs .tab')) el.classList.toggle('on', el.dataset.tab === t);
  renderPanel();
}

export function renderPanel() {
  if (!body) return;
  hideHover();
  stopBankPreview();
  body.innerHTML = '';
  try {
    if (tab === 'media') body.append(mediaPanel());
    else if (tab === 'text') body.append(textPanel());
    else if (tab === 'fx') body.append(fxPanel());
    else if (tab === 'templates') body.append(templatesPanel());
    else if (tab === 'audio') body.append(audioPanel());
    else if (tab === 'stock') body.append(stockPanel());
    else if (tab === 'cc') body.append(ccPanel());
  } catch (e) {
    console.error(e);
    body.append(h('div.pad', 'Erro ao montar painel: ' + e.message));
  }
}

/* ------------------------------ helpers ------------------------------ */
const hint = (...kids) => h('p.hint', icon('info', 'ic sm'), ...kids);

export function layerTrack() {
  const sel = scopeTracks().find((t) => t.id === S.selTrack && t.type === 'layer');
  if (sel && !trackLocked(sel)) return sel;
  return scopeTracks().find((t) => t.type === 'layer' && !trackLocked(t)) || null;
}

function trackFree(track, at, dur) {
  if (!track || trackLocked(track)) return false;
  return !scopeClips().some((c) => c.trackId === track.id && c.start < at + dur - 0.001 && c.start + c.dur > at + 0.001);
}

/** Acha (ou cria) uma camada livre para o clipe — evita sobrepor clipes na mesma linha. */
export function pickTrackFor(at, dur) {
  const sel = scopeTracks().find((t) => t.id === S.selTrack && t.type === 'layer' && trackFree(t, at, dur));
  if (sel) return sel;
  const free = scopeTracks().find((t) => t.type === 'layer' && trackFree(t, at, dur));
  if (free) return free;
  return addTrack({ name: `Camada ${scopeTracks().filter((t) => t.type === 'layer').length + 1}`, at: 0 });
}

export function addAssetToTimeline(asset, at = S.time) {
  const dur = asset.kind === 'image' ? 5 : Math.max(0.2, asset.duration || 5);
  snapshot();
  const track = pickTrackFor(at, dur);
  const clip = newClip(
    asset.kind === 'audio' ? 'audio' : asset.kind === 'image' ? 'image' : 'video',
    track.id, at, dur,
    { assetId: asset.id, name: asset.name },
  );
  scopeClips().push(clip);
  select([clip.id], track.id);
  touch('add');
  return clip;
}

export function addTextClip(preset = 'title', at = S.time, text) {
  const P = {
    title: { size: 110, weight: 800, content: text || 'TÍTULO', bg: '', border: '', card: false },
    subtitle: { size: 64, weight: 700, content: text || 'Subtítulo', bg: '', card: false },
    caption: { size: 46, weight: 600, content: text || 'Legenda', bg: '#000000', card: true },
    lower: { size: 52, weight: 700, align: 'left', content: text || 'Nome\nCargo', bg: '#0d0f12', card: true, pad: 26 },
    badge: { size: 44, weight: 800, upper: true, content: text || 'NOVO', bg: '#b5f24b', color: '#0a0b0d', pad: 20 },
  }[preset] || {};
  snapshot();
  const track = pickTrackFor(at, 4);
  const clip = newClip('text', track.id, at, 4, {
    name: text ? text.slice(0, 24) : preset,
    text: {
      content: P.content || 'Texto', font: 'Inter', size: P.size || 96, weight: P.weight || 800,
      color: P.color || '#ffffff', align: P.align || 'center', lh: 1.15, boxW: 0,
      pad: P.pad ?? 20, bg: P.bg || '', bgAlpha: 0.72, radius: 10,
      border: P.border || '', borderW: 0, shadow: true, shadowBlur: 20, anim: 'none',
      tracking: 0, upper: !!P.upper,
    },
  });
  scopeClips().push(clip);
  select([clip.id], track.id);
  touch('add-text');
  return clip;
}
export function addFilterClip(adjust, dur = 6) {
  const at = S.time;
  const length = Math.max(1, Math.min(dur, Math.max(2, projectDuration() - at || dur)));
  let ft = scopeTracks().find((t) => t.type === 'filter' && trackFree(t, at, length));
  snapshot();
  if (!ft) ft = addTrack({ name: 'Filtro', type: 'filter', at: 0 });
  const clip = newClip('filter', ft.id, at, length, { name: 'Filtro' });
  Object.assign(clip.adjust, adjust);
  Object.assign(clip.transform, { opacity: 1 });
  scopeClips().push(clip);
  select([clip.id], ft.id);
  touch('add-filter');
  return clip;
}

export function addAssetFromFile() {
  pickFile({ accept: 'video/*,audio/*,image/*', multiple: true }).then((files) => {
    if (files.length) importFiles(files).then(renderPanel);
  });
}

/* -------------------------------- mídia -------------------------------- */
function mediaPanel() {
  const wrap = h('div.pane');
  wrap.append(h('div.pane-head', h('span', 'Biblioteca'), h('span.muted', `${assets.size} ${assets.size === 1 ? 'item' : 'itens'}`)));
  if (!assets.size) {
    wrap.append(h('div.pane-empty', 'Importe vídeos, imagens e áudios. Eles ficam salvos no navegador e vinculados ao projeto.'));
  }
  const grid = h('div.asset-grid');
  for (const a of assets.values()) {
    const card = h('div.asset', { title: `${a.name}\n${a.kind} · ${a.duration ? a.duration.toFixed(1) + 's' : ''}\nClique para adicionar na timeline`, dataset: { asset: a.id } },
      h('div.asset-thumb' + (a.kind === 'audio' ? '.audio' : ''), a.thumb ? { style: { backgroundImage: `url(${a.thumb})` } } : {}),
      h('div.asset-kind', a.kind === 'video' ? 'VÍDEO' : a.kind === 'audio' ? 'ÁUDIO' : 'IMG'),
      h('div.asset-name', a.name),
      h('button.asset-x', { title: 'Remover' }, '×'),
    );
    if ((a.kind === 'audio' || a.kind === 'video') && a.waveTarget) {
      const bar = h('div.asset-waveprog');
      bar.style.width = Math.round((a.waveProgress || 0) * 100) + '%';
      if (a.waveDone) bar.classList.add('done');
      card.querySelector('.asset-thumb').append(bar);
    }
    if (a.kind === 'audio' && (a.thumbWave || a.wave)) {
      const thumb = card.querySelector('.asset-thumb');
      thumb.style.backgroundImage = `url(${a.thumbWave || a.wave})`;
      thumb.dataset.waveRev = String(a.waveRev || 0);
    }
    if (a.kind === 'video' && !a.thumb) {
      import('./media.js').then(({ thumbOf }) => thumbOf(a).then((t) => { if (t) { a.thumb = t; card.querySelector('.asset-thumb').style.backgroundImage = `url(${t})`; } }));
    }
    card.addEventListener('click', (e) => {
      if (e.target.closest('.asset-x')) { removeAsset(a.id); renderPanel(); return; }
      addAssetToTimeline(a);
    });
    grid.append(card);
  }
  wrap.append(grid);
  if (assets.size) wrap.append(hint('Clique em um item para adicionar na posição do playhead.'));
  folderSection(wrap);
  return wrap;
}

/* --------------------------- pasta local --------------------------- */
function folderSection(wrap) {
  wrap.append(h('div.divider'));
  wrap.append(h('div.pane-head', h('span', 'Pasta local'), h('span.muted', 'File System Access')));
  const pid = S.project?.id;
  const tree = h('div.folder-tree');
  const status = h('div.whisper-status', 'Vincule uma pasta do computador para importar os assets dela mais rápido.');
  const linkBtn = h('button.btn.wide', 'Vincular pasta local…');
  const importAll = h('button.tgl', 'Importar todos');
  importAll.hidden = true;
  let handle = null;

  if (!window.showDirectoryPicker) {
    status.textContent = 'Seu navegador não expõe a API de pastas locais (use Chrome/Edge).';
  }

  const useHandle = async (h2) => {
    handle = h2;
    tree.innerHTML = '';
    importAll.hidden = false;
    status.textContent = 'Pasta vinculada: ' + h2.name;
    await listDir(h2, 0, tree);
  };

  // pasta vinculada anteriormente (precisa de permissão de novo)
  getFolderLink(pid).then(async (row) => {
    if (!row?.handle) return;
    try {
      const perm = await row.handle.queryPermission({ mode: 'read' });
      if (perm === 'granted') {
        await useHandle(row.handle);
      } else {
        status.textContent = `Pasta "${row.name}" vinculada — autorize o acesso para navegar.`;
        linkBtn.textContent = 'Reconectar pasta';
        linkBtn.onclick = async () => {
          try {
            if (await row.handle.requestPermission({ mode: 'read' }) === 'granted') await useHandle(row.handle);
            else toast('Permissão negada', 'err');
          } catch { toast('Não foi possível acessar a pasta', 'err'); }
        };
      }
    } catch { }
  }).catch(() => { });

  if (window.showDirectoryPicker) {
    linkBtn.addEventListener('click', async () => {
      try {
        const h2 = await window.showDirectoryPicker({ mode: 'read' });
        try { await putFolderLink({ projectId: pid, handle: h2, name: h2.name }); } catch { }
        await useHandle(h2);
      } catch (e) {
        if (e?.name !== 'AbortError') toast('Não foi possível abrir a pasta', 'err');
      }
    });
  }

  importAll.addEventListener('click', async () => {
    if (!handle) return;
    importAll.disabled = true;
    try {
      const files = [];
      const gather = async (dir) => {
        for await (const [, ent] of dir.entries()) {
          if (ent.kind === 'directory') await gather(ent);
          else {
            const f = await ent.getFile();
            if (kindOf(f)) files.push(f);
          }
        }
      };
      await gather(handle);
      if (!files.length) { toast('Nenhuma mídia na pasta', 'err'); return; }
      const added = await importFiles(files);
      toast(`${added.length} item(ns) importados`);
      renderPanel();
    } catch (e) { toast('Falha ao importar a pasta', 'err'); }
    importAll.disabled = false;
  });

  wrap.append(linkBtn, importAll, tree, status);
  wrap.append(hint('A pasta fica vinculada a este projeto. O navegador pede permissão de leitura e você pode revogar quando quiser.'));
}

async function listDir(dir, depth, box) {
  const entries = [];
  for await (const [name, ent] of dir.entries()) entries.push([name, ent]);
  entries.sort((a, b) => (a[1].kind === b[1].kind ? a[0].localeCompare(b[0]) : a[1].kind === 'directory' ? -1 : 1));
  for (const [name, ent] of entries) {
    if (ent.kind === 'directory') {
      const ico = h('span.fd-ico', '▸');
      const row = h('div.fd-row.fd-dir', { style: { paddingLeft: 6 + depth * 12 + 'px' } }, ico, h('span.fd-name', name));
      const kids = h('div.fd-kids');
      kids.hidden = true;
      let loaded = false;
      row.addEventListener('click', async () => {
        if (!loaded) { loaded = true; await listDir(ent, depth + 1, kids); }
        kids.hidden = !kids.hidden;
        ico.textContent = kids.hidden ? '▸' : '▾';
      });
      box.append(row, kids);
      continue;
    }
    const kind = kindOf({ name, type: '' });
    if (!kind) continue;
    const row = h('div.fd-row.fd-file', {
      style: { paddingLeft: 6 + depth * 12 + 'px' },
      title: 'Clique para importar para a biblioteca',
    },
      h('span.fd-ico', kind === 'audio' ? '♪' : kind === 'image' ? '▧' : '▶'),
      h('span.fd-name', name));
    let hx = 0, hy = 0;
    row.addEventListener('pointerenter', (ev) => {
      hx = ev.clientX; hy = ev.clientY;
      hoverPoint = { x: hx, y: hy };
      scheduleHover(ent, name);
    });
    row.addEventListener('pointermove', (ev) => { hx = ev.clientX; hy = ev.clientY; hoverPoint = { x: hx, y: hy }; placeHover(hx, hy); });
    row.addEventListener('pointerleave', hideHover);
    row.addEventListener('click', async () => {
      hideHover();
      try {
        const f = await ent.getFile();
        const [asset] = await importFiles([f]);
        if (asset) toast('Importado: ' + f.name);
      } catch { toast('Falha ao ler o arquivo', 'err'); }
    });
    box.append(row);
  }
}

/* ------------------- preview ao passar o mouse na pasta ------------------- */
let hoverCard = null, hoverTimer = 0, hoverUrl = null, hoverJob = 0;
let hoverPoint = { x: 0, y: 0 };
let hoverAC = null;
let hoverAudio = null;

function hideHover() {
  clearTimeout(hoverTimer);
  hoverTimer = 0;
  hoverJob++;
  if (hoverAudio) {
    try { hoverAudio.pause(); hoverAudio.src = ''; } catch { }
    hoverAudio = null;
  }
  if (hoverCard?._video) {
    try { hoverCard._video.pause(); hoverCard._video.src = ''; } catch { }
  }
  if (hoverCard) { hoverCard.remove(); hoverCard = null; }
  if (hoverUrl) { URL.revokeObjectURL(hoverUrl); hoverUrl = null; }
}

function placeHover(x, y) {
  if (!hoverCard) return;
  hoverPoint = { x, y };
  const w = hoverCard.offsetWidth, hh = hoverCard.offsetHeight;
  hoverCard.style.left = Math.max(4, Math.min(x + 16, innerWidth - w - 8)) + 'px';
  hoverCard.style.top = Math.max(4, Math.min(y + 16, innerHeight - hh - 8)) + 'px';
}

function scheduleHover(ent, name) {
  hideHover();
  hoverTimer = setTimeout(() => { buildHover(ent, name, ++hoverJob); }, 160);
}

async function buildHover(ent, name, job) {
  try {
    const f = await ent.getFile();
    if (job !== hoverJob) return;
    const kind = kindOf(f);
    if (!kind) return;
    const card = h('div.file-preview');
    card.append(h('div.fp-name', name));
    if (kind === 'image' || kind === 'video') {
      hoverUrl = URL.createObjectURL(f);
      card.append(kind === 'image'
        ? h('img.fp-img', { src: hoverUrl, alt: name })
        : h('video.fp-video', { src: hoverUrl, muted: true, preload: 'metadata' }));
    } else {
      const wave = await audioMiniWave(f);
      if (job !== hoverJob) return;
      card.append(wave);
      // prévia sonora: o cartão não recebe clique, então toca sozinho
      try {
        hoverUrl = URL.createObjectURL(f);
        hoverAudio = new Audio(hoverUrl);
        hoverAudio.loop = true;
        hoverAudio.volume = 0.8;
        const badge = h('div.fp-play', 'tocando…');
        card.append(badge);
        hoverAudio.play()
          .then(() => { badge.textContent = '▶ tocando'; badge.classList.add('on'); })
          .catch(() => { badge.textContent = 'autoplay bloqueado pelo navegador'; });
      } catch { }
    }
    document.body.append(card);
    hoverCard = card;
    placeHover(hoverPoint.x, hoverPoint.y);
  } catch { }
}

async function audioMiniWave(file) {
  try {
    const ab = await file.arrayBuffer();
    hoverAC ||= new (window.AudioContext || window.webkitAudioContext)();
    const buf = await hoverAC.decodeAudioData(ab.slice(0));
    const cv = document.createElement('canvas');
    cv.className = 'fp-wave';
    cv.width = 168;
    cv.height = 46;
    const x = cv.getContext('2d');
    const d = buf.getChannelData(0);
    const step = Math.max(1, Math.floor(d.length / cv.width));
    x.fillStyle = 'rgba(181,242,75,.8)';
    for (let i = 0; i < cv.width; i++) {
      let p = 0;
      for (let j = 0; j < step; j++) { const v = Math.abs(d[i * step + j] || 0); if (v > p) p = v; }
      const hh = Math.max(1, p * (cv.height - 2));
      x.fillRect(i, cv.height - hh, 1, hh);
    }
    const wrap = h('div');
    wrap.append(cv, h('div.fp-meta', `${buf.duration.toFixed(1)}s · ${Math.round(buf.sampleRate / 1000)} kHz`));
    return wrap;
  } catch {
    return h('div.fp-meta', 'áudio');
  }
}

/** Atualiza só o cartão quando a onda progressiva avança. */
export function refreshAssetWave(a) {
  if (!a || !(a.thumbWave || a.wave)) return;
  const card = document.querySelector(`.asset[data-asset="${a.id}"]`);
  if (!card) return;
  const thumb = card.querySelector('.asset-thumb');
  const rev = String(a.waveRev || 0);
  if (thumb && a.kind === 'audio' && thumb.dataset.waveRev !== rev) {
    thumb.style.backgroundImage = `url(${a.thumbWave || a.wave})`;
    thumb.dataset.waveRev = rev;
  }
  let bar = card.querySelector('.asset-waveprog');
  if (!bar && !a.waveDone) {
    bar = document.createElement('div');
    bar.className = 'asset-waveprog';
    bar.style.width = Math.round((a.waveProgress || 0) * 100) + '%';
    const thumb = card.querySelector('.asset-thumb');
    if (thumb) thumb.append(bar);
  }
  if (bar) {
    bar.style.width = Math.round((a.waveProgress || 0) * 100) + '%';
    bar.classList.toggle('done', !!a.waveDone);
  }
}

/* -------------------------------- texto -------------------------------- */
function textPanel() {
  const wrap = h('div.pane');
  wrap.append(h('div.pane-head', h('span', 'Texto rápido')));
  const list = h('div.preset-list');
  const items = [
    ['title', 'Título grande', 'Aa'],
    ['subtitle', 'Subtítulo', 'Aa'],
    ['caption', 'Legenda com fundo', 'Aa'],
    ['lower', 'Lower third', 'Aa'],
    ['badge', 'Badge / etiqueta', 'Aa'],
  ];
  for (const [id, label, ico] of items) {
    const b = h('button.preset', h('span.preset-ico', ico), h('span.preset-label', label));
    b.addEventListener('click', () => { addTextClip(id); });
    list.append(b);
  }
  wrap.append(list);
  wrap.append(hint('Depois de adicionar, edite fonte, cor, caixa e animação no inspetor à direita.'));
  return wrap;
}

/* ------------------------------ modelos ------------------------------ */
const BUILTIN_TEMPLATES = [
  {
    id: 'open', name: 'Abertura', desc: 'Título com fade de entrada e saída',
    build(at) {
      const c = addTextClip('title', at, 'TÍTULO');
      c.anim = { ...c.anim, fadeIn: 0.5, fadeOut: 0.5 };
    },
  },
  {
    id: 'lower', name: 'Lower third', desc: 'Nome e cargo no canto',
    build(at) { addTextClip('lower', at, 'NOME\nCargo'); },
  },
  {
    id: 'count', name: 'Contagem 3·2·1', desc: 'Três números de 1s',
    build(at) {
      ['3', '2', '1'].forEach((n, i) => { const c = addTextClip('title', at + i, n); c.dur = 1; });
    },
  },
  {
    id: 'social', name: 'Legenda social', desc: 'Legenda com caixa preta',
    build(at) { addTextClip('caption', at, 'Sua legenda aqui'); },
  },
];

function runTemplate(build, at) {
  const h0 = S.history.length;
  build(at);
  // um único passo de undo para o modelo inteiro
  if (S.history.length > h0 + 1) S.history.splice(h0 + 1, S.history.length - h0 - 1);
  touch('template');
  toast('Modelo aplicado');
}

function savedTemplates() {
  const st = loadSettings();
  return Array.isArray(st.templates) ? st.templates : [];
}
function storeTemplates(list) {
  const st = loadSettings();
  st.templates = list;
  saveSettings(st);
  renderPanel();
}

function saveSelectionAsTemplate() {
  const cs = selectedClips();
  if (!cs.length) { toast('Selecione clipes na timeline primeiro', 'err'); return; }
  const idx = new Map();
  const tracks = [];
  for (const c of cs) {
    if (idx.has(c.trackId)) continue;
    const t = trackById(c.trackId);
    idx.set(c.trackId, tracks.length);
    tracks.push({
      name: t?.name || 'Camada', type: t?.type || 'layer', filterMode: t?.filterMode || 'below',
      opacity: t?.opacity ?? 1, volume: t?.volume ?? 1, blend: t?.blend || 'normal',
    });
  }
  const min = Math.min(...cs.map((c) => c.start));
  const clips = cs.map((c) => {
    const copy = JSON.parse(JSON.stringify(c));
    copy.start = Math.round((c.start - min) * 1000) / 1000;
    copy.trackId = idx.get(c.trackId);
    copy.linkedId = null;
    return copy;
  });
  const list = savedTemplates();
  const name = (window.prompt('Nome do modelo', 'Modelo ' + (list.length + 1)) || '').trim();
  if (!name) return;
  storeTemplates([...list, { id: 'tpl_' + uid(), name, createdAt: Date.now(), tracks, clips }]);
  toast('Modelo salvo: ' + name);
}

function applySavedTemplate(tpl) {
  if (!tpl.clips?.length) return;
  snapshot();
  const at = S.time;
  const min = Math.min(...tpl.clips.map((c) => c.start));
  const trackMap = new Map();
  for (let i = (tpl.tracks || []).length - 1; i >= 0; i--) {
    const t = tpl.tracks[i];
    const nt = addTrack({ name: t.name || 'Camada', type: t.type === 'filter' ? 'filter' : 'layer', at: 0 });
    if (nt.type === 'filter') nt.filterMode = t.filterMode || 'below';
    nt.opacity = t.opacity ?? 1;
    nt.volume = t.volume ?? 1;
    nt.blend = t.blend || 'normal';
    trackMap.set(i, nt.id);
  }
  const ids = [];
  const fallback = [...trackMap.values()][0];
  for (const c of tpl.clips) {
    const copy = JSON.parse(JSON.stringify(c));
    const old = copy.start;
    copy.id = 'c_' + uid();
    copy.trackId = trackMap.get(typeof c.trackId === 'number' ? c.trackId : 0) || fallback;
    copy.start = Math.round((at + old - min) * 1000) / 1000;
    shiftCompoundContent(copy, copy.start - old);
    copy.linkedId = null;
    scopeClips().push(copy);
    ids.push(copy.id);
  }
  select(ids);
  touch('template');
  toast('Modelo aplicado: ' + tpl.name);
}

function templatesPanel() {
  const wrap = h('div.pane');
  wrap.append(h('div.pane-head', h('span', 'Modelos prontos'), h('span.muted', 'no playhead')));
  const grid = h('div.tpl-grid');
  for (const tpl of BUILTIN_TEMPLATES) {
    const b = h('button.tpl', h('span.tpl-name', tpl.name), h('span.tpl-desc', tpl.desc));
    b.addEventListener('click', () => runTemplate(tpl.build, S.time));
    grid.append(b);
  }
  wrap.append(grid);
  wrap.append(h('div.divider'));
  const saved = savedTemplates();
  wrap.append(h('div.pane-head', h('span', 'Meus modelos'), h('span.muted', saved.length + ' salvos')));
  const list = h('div.tpl-list');
  if (!saved.length) list.append(hint('Selecione clipes na timeline e salve como modelo para reaproveitar textos, estilos e efeitos.'));
  for (const tpl of saved) {
    const row = h('div.tpl-row',
      h('span.tpl-name', tpl.name),
      h('button.tgl.sm', { onclick: () => applySavedTemplate(tpl) }, 'Aplicar'),
      h('button.icon-btn', { title: 'Excluir modelo', onclick: () => storeTemplates(savedTemplates().filter((x) => x.id !== tpl.id)) }, '×'),
    );
    list.append(row);
  }
  wrap.append(list);
  const save = h('button.btn.wide', 'Salvar seleção como modelo');
  save.addEventListener('click', saveSelectionAsTemplate);
  wrap.append(save);
  return wrap;
}

/* ------------------------------- efeitos ------------------------------- */
const FX = [
  { id: 'cine', name: 'Cinema', adj: { brightness: 0.97, contrast: 1.18, saturate: 0.9, hue: -5 } },
  { id: 'vivid', name: 'Vivo', adj: { brightness: 1.05, contrast: 1.1, saturate: 1.5 } },
  { id: 'bw', name: 'Preto & branco', adj: { gray: 1, contrast: 1.12 } },
  { id: 'warm', name: 'Quente', adj: { brightness: 1.03, saturate: 1.2, sepia: 0.28, hue: -10 } },
  { id: 'cold', name: 'Frio', adj: { brightness: 1.02, saturate: 0.95, hue: 14 } },
  { id: 'soft', name: 'Suave', adj: { brightness: 1.06, contrast: 0.92, blur: 1.2, saturate: 0.95 } },
  { id: 'fade', name: 'Faded film', adj: { brightness: 1.08, contrast: 0.82, saturate: 0.8, sepia: 0.15 } },
  { id: 'dream', name: 'Dreamy', adj: { brightness: 1.1, contrast: 0.95, blur: 2.5, saturate: 1.15 } },
];

function fxPanel() {
  const wrap = h('div.pane');
  wrap.append(h('div.pane-head', h('span', 'Camadas de efeito')));
  const grid = h('div.fx-grid');
  for (const fx of FX) {
    const b = h('button.fx', { style: { background: fxSwatch(fx) } }, h('span', fx.name));
    b.addEventListener('click', () => addFilterClip(fx.adj));
    grid.append(b);
  }
  wrap.append(grid);
  wrap.append(hint('O efeito entra como uma camada de filtro na posição do playhead. Arraste as bordas do clipe rosa para definir onde ele age.'));

  wrap.append(h('div.divider'));
  wrap.append(h('div.pane-head', h('span', 'Scripts & plugins')));
  wrap.append(hint('Carregue um arquivo .js que usa a API window.SteinCut (veja plugins/exemplo.js).'));
  const b = h('button.btn.wide', 'Carregar script…');
  b.addEventListener('click', () => {
    pickFile({ accept: '.js,text/javascript' }).then(async ([f]) => {
      if (!f) return;
      try {
        const code = await f.text();
        const fn = new Function('SteinCut', code + '\n//# sourceURL=' + f.name);
        fn(window.SteinCut);
        toast('Script carregado: ' + f.name);
      } catch (e) { toast('Erro no script: ' + e.message, 'err'); }
    });
  });
  wrap.append(b);
  return wrap;
}

function fxSwatch(fx) {
  const m = { cine: '200,170,120', vivid: '120,200,255', bw: '190,190,190', warm: '255,170,90', cold: '110,180,255', soft: '200,190,255', fade: '190,170,140', dream: '255,160,220' }[fx.id];
  return `linear-gradient(135deg, rgba(${m},.55), rgba(10,12,15,.4))`;
}

/* -------------------------------- áudio -------------------------------- */
let sfxCache = null;
function audioPanel() {
  const wrap = h('div.pane');
  soundBankSection(wrap);
  wrap.append(h('div.divider'));
  const b = h('button.btn.wide', 'Importar áudio do computador');
  b.addEventListener('click', addAssetFromFile);
  wrap.append(b);
  return wrap;
}

/* ------------------------- banco de sons (Freesound) ------------------------- */
let bankAudio = null;
/** Estado do banco de sons entre re-renders do painel. */
const bank = { q: '', sort: 'score', page: 0, count: 0, items: [] };
function stopBankPreview() {
  if (!bankAudio) return;
  try { bankAudio.pause(); } catch { }
  bankAudio = null;
}

function soundBankSection(wrap) {
  wrap.append(h('div.divider'));
  wrap.append(h('div.pane-head', h('span', 'Banco de sons'), h('span.muted', 'Freesound')));
  const input = h('input.text.full', { type: 'search', placeholder: 'Buscar sons e efeitos… (Enter)' });
  const sortSel = h('select.sel.full', SOUND_SORTS.map((o) => h('option', { value: o.value }, o.label)));
  const list = h('div.as-list');
  const status = h('div.whisper-status', 'Sons e efeitos do Freesound (CC0 / Creative Commons).');
  const more = h('button.tgl.sm', 'Mais resultados');
  more.hidden = true;
  input.value = bank.q;
  sortSel.value = bank.sort;

  const soundItem = (s) => {
    const url = previewURL(s);
    const dur = s.duration ? s.duration.toFixed(1) + 's' : '';
    const playBtn = h('button.tgl.sm', '▶');
    const addBtn = h('button.tgl.sm', '＋');
    playBtn.disabled = !url;
    addBtn.disabled = !url;
    playBtn.addEventListener('click', () => {
      if (bankAudio && bankAudio.src === url && !bankAudio.paused) {
        stopBankPreview();
        playBtn.textContent = '▶';
        return;
      }
      stopBankPreview();
      bankAudio = new Audio(url);
      bankAudio.volume = 0.85;
      bankAudio.play().then(() => { playBtn.textContent = '‖'; }).catch(() => toast('Não foi possível tocar', 'err'));
      bankAudio.addEventListener('ended', () => { playBtn.textContent = '▶'; }, { once: true });
    });
    addBtn.addEventListener('click', async () => {
      if (!url) return;
      addBtn.disabled = true;
      addBtn.classList.add('busy');
      addBtn.textContent = '';
      const name = soundFileName(s);
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(String(r.status));
        const blob = await r.blob();
        const [asset] = await importFiles([new File([blob], name, { type: blob.type || 'audio/mpeg' })]);
        if (asset) { addAssetToTimeline(asset); toast('Importado: ' + asset.name); }
      } catch {
        const asset = await importFromURL(url, name, 'audio');
        if (asset) addAssetToTimeline(asset);
        toast('Importado por link');
      } finally {
        addBtn.disabled = false;
        addBtn.classList.remove('busy');
        addBtn.textContent = '＋';
      }
    });
    return h('div.as-wrap',
      h('div.as-item',
        h('div.as-main',
          h('div.as-title', s.name || ('Som ' + s.id)),
          h('div.as-meta', [s.username, dur, /zero|publicdomain/i.test(s.license || '') ? 'CC0' : s.license ? 'Creative Commons' : 'domínio público'].filter(Boolean).join(' · '))),
        playBtn, addBtn),
    );
  };

  const renderList = () => {
    list.innerHTML = '';
    for (const s of bank.items) list.append(soundItem(s));
    more.hidden = bank.items.length < 15 || bank.items.length >= bank.count;
    status.textContent = bank.count
      ? `${bank.count} sons · ${bank.items.length} carregados`
      : 'Sons e efeitos do Freesound (CC0 / Creative Commons).';
  };

  const doSearch = async (query, pg = 1, append = false) => {
    if (!DEFAULT_FREESOUND_KEY) return;
    if (!append) { bank.items = []; bank.count = 0; list.innerHTML = ''; }
    bank.q = query;
    bank.sort = sortSel.value;
    status.textContent = 'Buscando…';
    try {
      const { count, results } = await searchSounds(query, { page: pg, sort: bank.sort });
      bank.page = pg;
      bank.count = count;
      bank.items.push(...results);
      renderList();
      if (!results.length && !bank.items.length) status.textContent = 'Nada encontrado.';
    } catch (e) {
      status.textContent = 'Falha na busca: ' + e.message;
    }
  };

  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doSearch(input.value.trim()); });
  sortSel.addEventListener('change', () => doSearch(bank.q, 1));
  more.addEventListener('click', () => doSearch(bank.q, bank.page + 1, true));

  wrap.append(input, sortSel, more, list, status);
  if (bank.items.length) renderList();
  else if (DEFAULT_FREESOUND_KEY) doSearch('', 1);
  else status.textContent = 'Sem chave do Freesound: defina FREESOUND_KEY no .env e rode npm run config.';
}

/* -------------------------------- stock -------------------------------- */
function pexelsKey() {
  return (settings.pexelsKey || '').trim() || DEFAULT_PEXELS_KEY;
}

function stockPanel() {
  const wrap = h('div.pane');
  wrap.append(h('div.pane-head', h('span', 'Banco grátis'), h('span.muted', 'Pexels')));
  const searchRow = h('div.row2',
    h('input.text', { id: 'pxq', placeholder: 'buscar vídeos e fotos…' }),
    h('button.btn.sm', { onclick: () => doSearch() }, 'Buscar'),
  );
  const tabRow = h('div.row2');
  const sortRow = h('div.row2');
  const sortSel = h('select.sel.full');
  const moreBtn = h('button.btn.wide', 'Mais resultados');
  moreBtn.hidden = true;
  const results = h('div.asset-grid', { id: 'pxres' });
  wrap.append(searchRow, tabRow, sortRow, results, moreBtn);
  if (!pexelsKey()) wrap.append(hint('Sem chave do Pexels: defina PEXELS_KEY no .env e rode npm run config.'));
  wrap.append(hint('Grátis para uso comercial pela licença Pexels. O arquivo é baixado para a biblioteca local quando possível.'));

  let data = { photos: [], videos: [] };
  let active = 'photos';
  const pages = { photos: 1, videos: 1 };
  let query = '';
  let sort = 'relevance';

  const SORTS = {
    photos: [
      ['relevance', 'Relevância'],
      ['res-desc', 'Maior resolução'],
      ['res-asc', 'Menor resolução'],
    ],
    videos: [
      ['relevance', 'Relevância'],
      ['dur-desc', 'Maior duração'],
      ['dur-asc', 'Menor duração'],
    ],
  };

  const bindPreview = (cardEl, thumb, label, videoUrl = null) => {
    cardEl.addEventListener('pointerenter', (ev) => {
      hoverPoint = { x: ev.clientX, y: ev.clientY };
      hideHover();
      const card = h('div.file-preview', h('div.fp-name', label));
      if (videoUrl) {
        const ld = h('div.fp-loader', h('span.fp-spin'));
        const v = h('video.fp-video', { src: videoUrl, muted: true, loop: true, playsinline: true, autoplay: true });
        card._video = v;
        v.addEventListener('canplay', () => {
          ld.remove();
          v.play().catch(() => { });
        }, { once: true });
        v.addEventListener('error', () => {
          ld.remove();
          card.append(h('img.fp-img', { src: thumb, alt: label }));
        }, { once: true });
        card.append(ld, v);
      } else {
        card.append(h('img.fp-img', { src: thumb, alt: label }));
      }
      document.body.append(card);
      hoverCard = card;
      placeHover(hoverPoint.x, hoverPoint.y);
    });
    cardEl.addEventListener('pointermove', (ev) => placeHover(ev.clientX, ev.clientY));
    cardEl.addEventListener('pointerleave', hideHover);
  };

  const addCard = (thumb, label, url, kind, videoUrl = null) => {
    const card = h('div.asset', h('div.asset-thumb', { style: { backgroundImage: `url(${thumb})` } }), h('div.asset-name', label));
    bindPreview(card, thumb, label, videoUrl);
    card.addEventListener('click', async () => {
      card.classList.add('busy');
      try {
        const a = await importFromURL(url, label.slice(0, 30), kind);
        addAssetToTimeline(a);
        toast('Adicionado: ' + label);
      } catch (e) { toast('Falha ao baixar', 'err'); }
      card.classList.remove('busy');
    });
    results.append(card);
  };

  const sorted = (list) => {
    const arr = [...list];
    if (sort === 'res-desc') arr.sort((a, b) => (b.width * b.height) - (a.width * a.height));
    else if (sort === 'res-asc') arr.sort((a, b) => (a.width * a.height) - (b.width * b.height));
    else if (sort === 'dur-desc') arr.sort((a, b) => (b.duration || 0) - (a.duration || 0));
    else if (sort === 'dur-asc') arr.sort((a, b) => (a.duration || 0) - (b.duration || 0));
    return arr;
  };

  const renderSort = () => {
    sortRow.innerHTML = '';
    sortSel.innerHTML = '';
    for (const [v, l] of SORTS[active]) sortSel.append(h('option', { value: v }, l));
    sortSel.value = sort;
    sortRow.append(h('span.muted', 'Ordenar'), sortSel);
  };

  const renderTab = () => {
    tabRow.innerHTML = '';
    for (const [id, label] of [['photos', 'Fotos'], ['videos', 'Vídeos']]) {
      const n = data[id].length;
      const b = h('button.tgl.sm' + (active === id ? '.on' : ''), `${label}${n ? ' · ' + n : ''}`);
      b.addEventListener('click', () => {
        active = id;
        sort = 'relevance';
        renderTab();
        renderSort();
        renderResults();
      });
      tabRow.append(b);
    }
  };

  const renderResults = () => {
    hideHover();
    results.innerHTML = '';
    if (active === 'videos') {
      for (const v of sorted(data.videos)) {
        const files = (v.video_files || []).filter((f) => f.file_type === 'video/mp4');
        const best = files.filter((f) => f.width <= 1440).sort((a, b) => a.width - b.width)[0] || files[0];
        const prev = [...files].sort((a, b) => a.width - b.width)[0];
        if (best) addCard(v.image, `Vídeo ${v.id}`, best.link, 'video', prev?.link || best.link);
      }
    } else {
      for (const p of sorted(data.photos)) addCard(p.src?.medium || p.src?.small, `Foto ${p.id}`, p.src?.large2x || p.src?.large, 'image');
    }
    if (!results.children.length) results.append(h('div.pane-empty', 'Nada encontrado.'));
    moreBtn.hidden = !data[active].length;
  };

  sortSel.addEventListener('change', () => { sort = sortSel.value; renderResults(); });

  async function fetchPage(pg) {
    const key = pexelsKey();
    if (active === 'photos') {
      const r = await fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(query)}&per_page=12&page=${pg}`, { headers: { Authorization: key } });
      const j = r.ok ? await r.json() : null;
      data.photos.push(...(j?.photos || []));
    } else {
      const r = await fetch(`https://api.pexels.com/videos/search?query=${encodeURIComponent(query)}&per_page=12&page=${pg}`, { headers: { Authorization: key } });
      const j = r.ok ? await r.json() : null;
      data.videos.push(...(j?.videos || []));
    }
    pages[active] = pg;
  }

  moreBtn.addEventListener('click', async () => {
    if (!query) return;
    moreBtn.disabled = true;
    moreBtn.textContent = 'Carregando…';
    try {
      await fetchPage(pages[active] + 1);
      renderTab();
      renderResults();
    } catch (e) { toast('Falha ao paginar', 'err'); }
    moreBtn.disabled = false;
    moreBtn.textContent = 'Mais resultados';
  });

  async function doSearch() {
    const q = searchRow.querySelector('#pxq').value.trim();
    if (!q) return;
    query = q;
    const key = pexelsKey();
    if (!key) { toast('Defina PEXELS_KEY no .env e rode npm run config', 'err'); return; }
    data = { photos: [], videos: [] };
    pages.photos = 1;
    pages.videos = 1;
    sort = 'relevance';
    results.innerHTML = '';
    tabRow.innerHTML = '';
    sortRow.innerHTML = '';
    moreBtn.hidden = true;
    results.append(h('div.pane-empty', 'Buscando…'));
    try {
      const [vids, pics] = await Promise.all([
        fetch(`https://api.pexels.com/videos/search?query=${encodeURIComponent(q)}&per_page=12`, { headers: { Authorization: key } }).then((r) => r.ok ? r.json() : null).catch(() => null),
        fetch(`https://api.pexels.com/v1/search?query=${encodeURIComponent(q)}&per_page=12`, { headers: { Authorization: key } }).then((r) => r.ok ? r.json() : null).catch(() => null),
      ]);
      data = { photos: pics?.photos || [], videos: vids?.videos || [] };
      active = data.photos.length ? 'photos' : 'videos';
      renderTab();
      renderSort();
      renderResults();
    } catch (e) {
      results.innerHTML = '';
      results.append(h('div.pane-empty', 'Erro na busca: ' + e.message));
    }
  }
  return wrap;
}

/* ------------------------------ legendas ------------------------------ */
function ccPanel() {
  const wrap = h('div.pane');
  wrap.append(h('div.pane-head', h('span', 'Legendas'), h('span.muted', 'ditado + Whisper')));
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const btn = h('button.btn.wide', dictating ? 'Parar ditado' : 'Iniciar ditado (microfone)');
  btn.addEventListener('click', () => toggleDictation(btn));
  wrap.append(btn);
  if (!SR) wrap.append(hint('Seu navegador não expõe a Web Speech API. Use Chrome/Edge, ou importe um .srt.'));
  wrap.append(hint('Fale e as legendas entram na timeline no playhead, em blocos. Funciona offline no Chrome com o pacote de idioma instalado.'));

  wrap.append(h('div.divider'));
  wrap.append(h('div.pane-head', h('span', 'Importar .srt / .vtt')));
  const b = h('button.btn.wide', 'Importar arquivo de legenda…');
  b.addEventListener('click', async () => {
    const [f] = await pickFile({ accept: '.srt,.vtt,text/plain' });
    if (!f) return;
    const text = await f.text();
    importSubtitles(text);
  });
  wrap.append(b);

  wrap.append(h('div.divider'));
  wrap.append(h('div.pane-head', h('span', 'Transcrever timeline'), h('span.muted', 'Whisper local')));
  const selModel = h('select.sel.full', WHISPER_MODELS.map((m) => h('option', { value: m.id }, m.label)));
  const selLang = h('select.sel.full', WHISPER_LANGS.map((l) => h('option', { value: l.id }, l.label)));
  const status = h('div.whisper-status', 'Transcreve o áudio do projeto inteiro (inclusive dentro de compostos). A primeira vez baixa o modelo.');
  const fill = h('span');
  const bar = h('div.whisper-bar', fill);
  bar.hidden = true;
  const wbtn = h('button.btn.wide', 'Transcrever com Whisper');
  const cancelBtn = h('button.tgl', 'Cancelar');
  cancelBtn.hidden = true;
  let ctrl = null;
  cancelBtn.addEventListener('click', () => { ctrl?.abort(); status.textContent = 'Cancelando…'; });
  wbtn.addEventListener('click', async () => {
    ctrl = new AbortController();
    wbtn.disabled = true;
    cancelBtn.hidden = false;
    bar.hidden = false;
    fill.style.width = '0%';
    status.textContent = 'Misturando o áudio da timeline…';
    try {
      const segs = await transcribeProject({
        model: selModel.value,
        language: selLang.value,
        signal: ctrl.signal,
        onProgress: (p) => {
          const pct = Math.round((p?.progress || 0) * 100);
          const stage = { mixing: 'Misturando áudio', loading: 'Carregando modelo', decoding: 'Decodificando', transcribing: 'Transcrevendo' }[p?.stage] || 'Processando';
          status.textContent = `${stage}… ${pct}%`;
          fill.style.width = pct + '%';
        },
      });
      const ids = addCaptionSegments(segs);
      status.textContent = ids.length
        ? `${ids.length} bloco${ids.length === 1 ? '' : 's'} na camada Transcrição`
        : 'Nenhuma fala detectada';
      if (ids.length) toast('Transcrição criada');
      renderPanel();
    } catch (e) {
      console.error(e);
      const msg = String(e?.message || e);
      status.textContent = 'Falhou: ' + msg;
      toast(/fetch|import|network|Failed/i.test(msg)
        ? 'Sem conexão para baixar o Whisper na primeira vez'
        : 'Transcrição falhou', 'err');
    } finally {
      wbtn.disabled = false;
      cancelBtn.hidden = true;
      ctrl = null;
    }
  });
  wrap.append(selModel, selLang, wbtn, h('div.row2', bar, cancelBtn), status);
  wrap.append(hint('Roda 100% no navegador (WebGPU, com fallback WASM). O modelo fica cacheado e depois funciona offline.'));

  wrap.append(h('div.divider'));
  transcriptSection(wrap);
  return wrap;
}

/* --------------------------- transcrição --------------------------- */
const srtTc = (t) => {
  const ms = Math.max(0, Math.round(t * 1000));
  const hh = Math.floor(ms / 3600000), mm = Math.floor(ms / 60000) % 60, ss = Math.floor(ms / 1000) % 60, mss = ms % 1000;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(mss).padStart(3, '0')}`;
};

function transcriptTrack() {
  return scopeTracks().find((t) => t.kind === 'transcript') || null;
}
function ensureTranscriptTrack() {
  let t = transcriptTrack();
  if (!t) {
    t = addTrack({ name: 'Transcrição', at: 0 });
    t.kind = 'transcript';
  }
  return t;
}
function transcriptBlocks() {
  const t = transcriptTrack();
  return t ? clipsOf(t.id) : [];
}

/** Baixa a transcrição atual como .srt */
export function exportSrt() {
  const blocks = transcriptBlocks();
  if (!blocks.length) { toast('Nenhuma transcrição para exportar', 'err'); return; }
  const txt = blocks.map((c, i) => `${i + 1}\n${srtTc(c.start)} --> ${srtTc(c.start + c.dur)}\n${(c.text?.content || '').trim()}\n`).join('\n');
  download(new Blob([txt], { type: 'text/plain;charset=utf-8' }), 'transcricao.srt');
  toast('SRT exportado');
}

function splitTranscriptBlock(c) {
  const words = String(c.text?.content || '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 2) { toast('Bloco curto demais para dividir', 'err'); return; }
  const end = c.start + c.dur;
  const at = (S.time > c.start + 0.05 && S.time < end - 0.05) ? S.time : c.start + c.dur / 2;
  const p = clamp((at - c.start) / Math.max(0.01, c.dur), 0.05, 0.95);
  const cut = clamp(Math.round(words.length * p), 1, words.length - 1);
  snapshot();
  const right = JSON.parse(JSON.stringify(c));
  right.id = 'c_' + uid();
  right.start = Math.round(at * 1000) / 1000;
  right.dur = Math.round((end - at) * 1000) / 1000;
  right.text.content = words.slice(cut).join(' ');
  c.dur = Math.round((at - c.start) * 1000) / 1000;
  c.text.content = words.slice(0, cut).join(' ');
  scopeClips().push(right);
  touch('caption');
}

function addTranscriptBlock() {
  snapshot();
  const track = ensureTranscriptTrack();
  const clip = newClip('text', track.id, S.time, 2, {
    name: 'legenda',
    text: {
      content: '', font: 'Inter', size: 44, weight: 600, color: '#fff',
      align: 'center', lh: 1.15, boxW: 0, pad: 16, bg: '#000', bgAlpha: 0.7,
      radius: 8, border: '', borderW: 0, shadow: true, shadowBlur: 16, anim: 'none',
      tracking: 0, upper: false,
    },
  });
  scopeClips().push(clip);
  select([clip.id], track.id);
  touch('caption');
  renderPanel();
}

function transcriptSection(wrap) {
  const blocks = transcriptBlocks();
  wrap.append(h('div.pane-head',
    h('span', 'Transcrição'),
    h('span.muted', blocks.length + ' bloco' + (blocks.length === 1 ? '' : 's')),
  ));
  wrap.append(h('div.row2',
    h('button.tgl', { onclick: () => exportSrt(), disabled: !blocks.length }, 'Exportar SRT'),
    h('button.tgl', { onclick: () => addTranscriptBlock() }, '+ Bloco'),
  ));
  if (!blocks.length) {
    wrap.append(hint('A transcrição cria a camada "Transcrição" com blocos de texto ligados aos tempos do áudio.'));
    return;
  }
  const list = h('div.tr-list');
  for (const c of blocks) {
    const time = h('button.tr-time', tc(c.start, S.project?.fps || 30));
    time.addEventListener('click', () => seek(c.start));
    const ta = h('textarea.tr-text', { rows: 2 });
    ta.value = c.text?.content || '';
    let ted = 0;
    const flush = () => { clearTimeout(ted); ted = 0; touch('caption'); };
    ta.addEventListener('input', () => {
      c.text.content = ta.value;
      clearTimeout(ted);
      ted = setTimeout(flush, 300);
    });
    ta.addEventListener('blur', () => { if (ted) flush(); });
    const split = h('button.icon-btn', { title: 'Dividir bloco' }, '÷');
    split.addEventListener('click', () => { splitTranscriptBlock(c); renderPanel(); });
    const del = h('button.icon-btn', { title: 'Excluir bloco' }, '×');
    del.addEventListener('click', () => { snapshot(); removeClip(c.id); touch('delete'); renderPanel(); });
    list.append(h('div.tr-block',
      h('div.tr-head', time, h('span.tr-dur', c.dur.toFixed(2) + 's'), h('span.spacer'), split, del),
      ta,
    ));
  }
  wrap.append(list);
  wrap.append(hint('Os blocos são os mesmos clipes da camada Transcrição: mover, aparar ou dividir na timeline reflete aqui.'));
}

/** Cria os blocos da transcrição na camada especial (segmentos em segundos). */
export function addCaptionSegments(segments, base = 0) {
  if (!segments?.length) return [];
  snapshot();
  const track = ensureTranscriptTrack();
  const ids = [];
  for (const seg of segments) {
    const start = Math.max(0, base + (seg.start || 0));
    const dur = Math.max(0.3, (seg.end || 0) - (seg.start || 0) || String(seg.text || '').split(/\s+/).length * 0.42 + 0.6);
    const clip = newClip('text', track.id, start, dur, {
      name: 'legenda',
      text: {
        content: seg.text, font: 'Inter', size: 44, weight: 600, color: '#fff',
        align: 'center', lh: 1.15, boxW: 0, pad: 16, bg: '#000', bgAlpha: 0.7,
        radius: 8, border: '', borderW: 0, shadow: true, shadowBlur: 16, anim: 'none',
        tracking: 0, upper: false,
      },
    });
    scopeClips().push(clip);
    ids.push(clip.id);
  }
  if (ids.length) select(ids);
  touch('captions');
  return ids;
}

let recognizer = null;
function toggleDictation(btn) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Web Speech API indisponível', 'err'); return; }
  if (dictating) { recognizer?.stop(); dictating = false; btn.textContent = 'Iniciar ditado (microfone)'; return; }
  recognizer = new SR();
  recognizer.lang = 'pt-BR';
  recognizer.continuous = true;
  recognizer.interimResults = true;
  recognizer.onresult = (e) => {
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (!e.results[i].isFinal) continue;
      const txt = e.results[i][0].transcript.trim();
      if (txt) addCaption(txt);
    }
  };
  recognizer.onerror = (e) => { toast('Erro no reconhecimento: ' + e.error, 'err'); };
  recognizer.onend = () => { if (dictating) { try { recognizer.start(); } catch { } } };
  recognizer.start();
  dictating = true;
  btn.textContent = 'Parar ditado';
  toast('Ditado ativo — fale para criar legendas');
}

function addCaption(text) {
  const clip = addTextClip('caption', S.time, text);
  clip.dur = clamp(text.split(/\s+/).length * 0.42 + 0.6, 1.2, 6);
  if (clip.text) clip.text.content = text;
  touch('caption');
  S.time += clip.dur + 0.06;
  emit('time', S.time);
}

export function importSubtitles(raw) {
  const blocks = raw.replace(/\r/g, '').split(/\n\s*\n/);
  const cues = [];
  const parseTc = (s) => {
    const m = s.trim().match(/(\d+):(\d+):(\d+)[,.](\d+)/);
    if (!m) return null;
    return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 1000;
  };
  for (const b of blocks) {
    const lines = b.split('\n').filter(Boolean);
    if (!lines.length) continue;
    let i = 0;
    if (/^\d+$/.test(lines[0].trim())) i = 1;
    const tl = lines[i]?.match(/(\d+:\d+:\d+[,.]\d+)\s*-->\s*(\d+:\d+:\d+[,.]\d+)/);
    if (!tl) continue;
    const start = parseTc(tl[1]), end = parseTc(tl[2]);
    const text = lines.slice(i + 1).join(' ').replace(/<[^>]+>/g, '').trim();
    if (text && start != null && end != null) cues.push({ start, end, text });
  }
  if (!cues.length) { toast('Nenhuma legenda encontrada', 'err'); return; }
  let track = layerTrack();
  if (!track) { snapshot(); track = addTrack({ name: 'Legendas', at: 0 }); }
  snapshot();
  for (const c of cues) {
    const clip = newClip('text', track.id, c.start, Math.max(0.5, c.end - c.start), {
      name: 'legenda',
      text: {
        content: c.text, font: 'Inter', size: 44, weight: 600, color: '#fff',
        align: 'center', lh: 1.15, boxW: 0, pad: 16, bg: '#000', bgAlpha: 0.7,
        radius: 8, border: '', borderW: 0, shadow: true, shadowBlur: 16, anim: 'none',
        tracking: 0, upper: false,
      },
    });
    scopeClips().push(clip);
  }
  touch('subtitles');
  toast(`${cues.length} legendas importadas`);
}

/* -------------------------------- toast -------------------------------- */
export function toast(msg, kind = 'ok') {
  const el = h('div.toast.' + kind, msg);
  document.getElementById('toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 400); }, 3200);
}

window.__scToast = toast;
