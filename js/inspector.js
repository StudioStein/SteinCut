import {
  S, clipById, trackById, touch, snapshot, maxDurFor, projectDuration,
  selectTracks, deleteTracks, duplicateTrack, groupTracks, ungroupTracks, toggleTrackProp,
  moveTrackOrder, childrenOf, trackHidden, trackLocked, trackMuted, decomposeCompound,
  scopeClips, enterCompound,
} from './state.js';
import { BLEND_MODES, FONTS, clipBBox, clipNaturalSize } from './render.js';
import { h, icon, setPath, getPath, clamp, tc, dbOf, fromDb } from './util.js';
import { emit, on } from './bus.js';
import { splitAudioClip } from './state.js';
import { toast } from './panels.js';
import { openMenu } from './contextmenu.js';
import { openCurveEditor } from './curveeditor.js';
import {
  KEY_LABELS, KEY_PATHS, EASES, keysAt, keyIndexAt, setKey, removeKeyAt,
  valueAt, hasKeys, scaleKeyTimes, transformAt,
} from './keyframes.js';

const KEY_TRACKS = new Set(KEY_PATHS);
const ANIMATABLE = KEY_TRACKS;

let root;
let builtFor = '';

export function initInspector() {
  root = document.getElementById('inspector');
  root.addEventListener('input', onInput);
  root.addEventListener('change', onInput);
  root.addEventListener('click', onClick);
  root.addEventListener('focusin', (e) => {
    if (e.target.matches('[data-p],[data-speed],[data-size]')) snapshot();
  }, true);
  on('time', () => updateKeyStates());
}

const targets = () => S.sel.map(clipById).filter(Boolean);
const curTrack = () => {
  const c = targets()[0];
  return trackById(c?.trackId || S.selTrack);
};
const selectedTracks = () => {
  const list = S.selTracks.map(trackById).filter(Boolean);
  if (list.length) return list;
  const t = curTrack();
  return t ? [t] : [];
};
const trackIds = () => selectedTracks().map((t) => t.id);

let inspTab = '';

export function renderInspector(force = false) {
  const clips = targets();
  const trackList = selectedTracks();
  const track = trackList.find((t) => t.id === S.selTrack) || trackList[0] || curTrack();
  const key = clips.map((c) => c.id).join(',') + '|' + trackList.map((t) => t.id).join(',') + '|' + (track?.id || '') + '|' + (clips[0]?.type || 'track') + '|' + (clips[0]?.mask?.on ? 'mask' : '');
  if (!force && key === builtFor) { refreshValues(); return; }
  builtFor = key;
  root.innerHTML = '';
  if (!clips.length && !trackList.length) {
    root.append(h('div.empty-insp', 'Selecione um clipe ou uma camada'));
    return;
  }
  const scroll = h('div.insp-scroll');
  root.append(scroll);
  if (!clips.length) {
    scroll.append(trackSection(trackList));
    refreshValues();
    return;
  }

  const c = clips[0];
  scroll.append(clipHeader(clips, track));

  const tabs = [];
  const add = (id, label, ic, node) => { if (node) tabs.push({ id, label, ic, node }); };
  const media = ['video', 'audio'].includes(c.type);
  if (c.type === 'text') add('text', 'Texto', 'text', textSection(c));
  if (c.type === 'audio') {
    add('audio', 'Áudio', 'audio', audioSection(c, track));
  } else {
    add('transform', 'Transform.', 'fit', transformSection(c));
    if (c.type === 'compound') add('compound', 'Composto', 'layers', compoundSection(c));
    if (c.type === 'filter') add('filter', 'Filtro', 'filter', filterSection(c, track));
    else if (c.type !== 'compound') add('adjust', 'Cor', 'sliders', adjustSection(c, 'Ajustes'));
    add('anim', 'Anim.', 'sparkle', animSection(c));
    add('trans', 'Trans.', 'transition', transitionSection(c));
    if (c.type === 'video') add('audio', 'Áudio', 'audio', audioSection(c, track));
  }
  if (media) add('speed', 'Veloc.', 'gauge', speedSection(c));
  if (c.type === 'video' && !c.linkedId) add('actions', 'Mais', 'more', actionsSection(c));

  if (!tabs.some((t) => t.id === inspTab)) inspTab = tabs[0].id;
  const nav = h('div.insp-tabs');
  const panes = h('div.insp-panes');
  for (const t of tabs) {
    nav.append(h('button.insp-tab', { title: t.label, class: t.id === inspTab ? 'on' : null, dataset: { itab: t.id } },
      icon(t.ic), h('span', t.label)));
    panes.append(h('div.insp-pane', { class: t.id === inspTab ? 'on' : null, dataset: { ipane: t.id } }, t.node));
  }
  nav.addEventListener('click', (e) => {
    const b = e.target.closest('[data-itab]');
    if (!b) return;
    inspTab = b.dataset.itab;
    for (const x of nav.children) x.classList.toggle('on', x.dataset.itab === inspTab);
    for (const x of panes.children) x.classList.toggle('on', x.dataset.ipane === inspTab);
  });
  scroll.append(nav, panes);
  refreshValues();
}

/* ------------------------------- helpers ------------------------------- */
const sec = (title, ...kids) => h('details.sec', { open: true }, h('summary', title), h('div.sec-body', ...kids));
const row = (label, ...ctrls) => h('div.row', h('span.k', label), h('span.v', ...ctrls));
const val = (path) => h('span.val', { 'data-show': path });

/** Diamante que liga/desliga o keyframe do atributo no playhead. */
function kfBtn(c, path) {
  const b = h('button.kfbtn', {
    type: 'button',
    'data-kf-btn': path,
    title: 'Keyframe de ' + (KEY_LABELS[path] || path),
  }, icon('key'));
  b.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    toggleKeyframe(c, path);
  });
  b.addEventListener('contextmenu', (e) => openKeyMenu(e, c, path));
  return b;
}

function toggleKeyframe(c, path) {
  const local = S.time - c.start;
  if (local < -1e-4 || local > c.dur + 1e-4) {
    toast('Posicione o playhead sobre o clipe');
    return;
  }
  snapshot();
  if (keyIndexAt(c, path, local) >= 0) removeKeyAt(c, path, local);
  else setKey(c, path, local, targetValue(path) ?? getPath(c, path), 'linear');
  touch('key');
  emit('restructure');
  renderInspector(true);
}

function openKeyMenu(e, c, path) {
  e.preventDefault();
  e.stopPropagation();
  const label = KEY_LABELS[path] || path;
  const local = clamp(S.time - c.start, 0, c.dur);
  const inside = S.time >= c.start - 1e-4 && S.time <= c.start + c.dur + 1e-4;
  const idx = inside ? keyIndexAt(c, path, local) : -1;
  const at = inside ? keysAt(c, local).filter((x) => x.path === path) : [];
  const eases = EASES.map((es) => ({
    label: 'Suavização · ' + es.label,
    icon: 'key',
    checked: at.length > 0 && at.every((x) => (x.key.e || 'linear') === es.value),
    disabled: !at.length,
    action: () => {
      snapshot();
      for (const x of at) x.key.e = es.value;
      touch('key');
      emit('restructure');
    },
  }));
  openMenu(e.clientX, e.clientY, [
    {
      label: 'Criar keyframe no playhead', icon: 'key', disabled: !inside || idx >= 0,
      action: () => {
        snapshot();
        setKey(c, path, local, targetValue(path) ?? getPath(c, path), 'linear');
        touch('key');
        emit('restructure');
        renderInspector(true);
      },
    },
    {
      label: 'Excluir keyframe no playhead', icon: 'trash', disabled: idx < 0,
      action: () => {
        snapshot();
        removeKeyAt(c, path, local);
        touch('key');
        emit('restructure');
        renderInspector(true);
      },
    },
    { separator: true },
    ...eases,
    {
      label: 'Curva personalizada…', icon: 'key', disabled: !at.length,
      action: () => at.length && openCurveEditor(at[0].key, () => renderInspector(true)),
    },
    { separator: true },
    {
      label: `Remover animação de ${label}`, icon: 'trash', danger: true, disabled: !hasKeys(c, path),
      action: () => {
        snapshot();
        delete c.keys[path];
        touch('key');
        emit('restructure');
        renderInspector(true);
      },
    },
  ]);
}

function num(path, { step = 1, min, max } = {}) {
  return h('input.num', { type: 'number', step, min, max, 'data-p': path, 'data-parse': 'num' });
}
function range(path, min, max, step = 0.01, opts = {}) {
  const extra = opts.db ? { 'data-db': '1' } : {};
  return h('div.rng',
    h('input', { type: 'range', min, max, step, 'data-p': path, 'data-parse': 'num', ...extra }),
    h('input.num', { type: 'number', min, max, step, 'data-p': path, 'data-parse': 'num', ...extra }));
}
function color(path, clearable = false) {
  const input = h('input.color', { type: 'color', 'data-p': path });
  if (!clearable) return input;
  return h('div.colorwrap', input, h('button.tgl.xbtn', { 'data-clear': path, title: 'Remover' }, '×'));
}
function check(path, label) {
  return h('label.chk', h('input', { type: 'checkbox', 'data-p': path, 'data-parse': 'bool' }), label);
}
function sel(path, options) {
  return h('select.sel.full', { 'data-p': path, 'data-parse': 'str' },
    options.map((o) => h('option', { value: o.value ?? o }, o.label ?? o)));
}
function toggleBtn(path, label, onLabel = label) {
  return h('button.tgl', { 'data-toggle': path, 'data-on': onLabel }, label);
}

/* ------------------------------- seções ------------------------------- */
function textSection(c) {
  c.text ||= {
    content: 'Seu texto aqui', font: 'Inter', size: 96, weight: 800, color: '#ffffff',
    align: 'center', lh: 1.15, boxW: 0, pad: 20, bg: '', bgAlpha: 0.65, radius: 12,
    border: '', borderW: 0, shadow: true, shadowBlur: 22, anim: 'none', tracking: 0, upper: false,
  };
  const t = c.text;
  return sec('Texto',
    h('textarea.ta', { 'data-p': 'text.content', rows: 3, placeholder: 'Escreva…' }, t.content || ''),
    row('Fonte', sel('text.font', FONTS.map((f) => ({ value: f.id, label: f.label })))),
    row('Tamanho', h('input.num', { type: 'number', min: 8, step: 1, 'data-p': 'text.size' })),
    row('Peso', sel('text.weight', [300, 400, 500, 600, 700, 800, 900].map((w) => ({ value: w, label: w })))),
    row('Cor', color('text.color')),
    row('Alinhamento', sel('text.align', [{ value: 'left', label: 'Esquerda' }, { value: 'center', label: 'Centro' }, { value: 'right', label: 'Direita' }])),
    row('Caixa (0=auto)', h('input.num', { type: 'number', min: 0, step: 10, 'data-p': 'text.boxW' })),
    row('Padding', h('input.num', { type: 'number', min: 0, step: 1, 'data-p': 'text.pad' })),
    row('Espaçamento', h('input.num', { type: 'number', step: 0.5, 'data-p': 'text.tracking' })),
    row('Entrelinha', h('input.num', { type: 'number', step: 0.05, min: 0.6, max: 3, 'data-p': 'text.lh' })),
    h('div.row', h('span.k', ''), check('text.upper', 'MAIÚSCULAS')),
    h('div.divider'),
    row('Fundo', color('text.bg', true)),
    row('Fundo opac.', range('text.bgAlpha', 0, 1, 0.01)),
    row('Borda', color('text.border', true)),
    row('Borda esp.', h('input.num', { type: 'number', min: 0, step: 0.5, 'data-p': 'text.borderW' })),
    row('Cantos', h('input.num', { type: 'number', min: 0, step: 1, 'data-p': 'text.radius' })),
    h('div.row', h('span.k', ''), check('text.shadow', 'Sombra')),
    row('Sombra blur', h('input.num', { type: 'number', min: 0, step: 1, 'data-p': 'text.shadowBlur' })),
    h('div.divider'),
    row('Animação', sel('text.anim', [
      { value: 'none', label: 'Nenhuma' },
      { value: 'pop', label: 'Pop' },
      { value: 'rise', label: 'Subir' },
      { value: 'type', label: 'Máquina de escrever' },
      { value: 'bounce', label: 'Bounce' },
    ])),
  );
}

function clipHeader(clips, track) {
  const c = clips[0];
  return h('div.insp-head',
    h('div.ih-row',
      h('span.badge.' + c.type, c.type),
      h('input.ih-name', { value: c.name || c.type, 'data-p': 'name', 'data-parse': 'str' }),
    ),
    h('div.ih-meta',
      h('span', { 'data-meta': 'range' }, `${tc(c.start)} → ${tc(c.start + c.dur)}`),
      h('span', { 'data-meta': 'dur' }, `${c.dur.toFixed(2)}s`),
      clips.length > 1 ? h('span.hl', `${clips.length} selecionados`) : null,
    ),
  );
}

/** Tamanho efetivo (px do projeto) do clipe no playhead. */
function clipSize(c) {
  const nat = clipNaturalSize(c);
  const tr = transformAt(c, clamp(S.time - c.start, 0, c.dur));
  return { w: nat.w * (tr.scale || 1) * (tr.sx ?? 1), h: nat.h * (tr.scale || 1) * (tr.sy ?? 1), nat, tr };
}

const NEUTRAL = {
  'transform.scale': 1, 'transform.opacity': 1,
  'audio.volume': 1, '__track.volume': 1,
  'mask.x': 0.08, 'mask.y': 0.08, 'mask.w': 0.84, 'mask.h': 0.84,
  'shake.speed': 6,
};
function neutralOf(path) {
  if (path in NEUTRAL) return NEUTRAL[path];
  if (/^(adjust\.|mask\.|shake\.|anim\.)/.test(path) || /^transform\.(x|y|rot)$/.test(path)) return 0;
  return null;
}
/** Leve encaixe no valor padrão, para "resetar" arrastando o slider. */
function snapNeutral(path, v, step) {
  const neu = neutralOf(path);
  if (neu == null) return v;
  return Math.abs(v - neu) <= step * 3 ? neu : v;
}

let aspectLock = true;

function applySize(which, v) {
  if (!(v > 0)) return;
  for (const c of targets()) {
    const sz = clipSize(c);
    if (!sz.w || !sz.h) continue;
    const ratio = which === 'w' ? v / sz.w : v / sz.h;
    if (aspectLock) c.transform.scale = (c.transform.scale || 1) * ratio;
    else if (which === 'w') c.transform.sx = (c.transform.sx ?? 1) * ratio;
    else c.transform.sy = (c.transform.sy ?? 1) * ratio;
    if (aspectLock && hasKeys(c, 'transform.scale')) {
      const local = S.time - c.start;
      if (local >= 0 && local <= c.dur) setKey(c, 'transform.scale', local, c.transform.scale);
    }
  }
  touch('edit');
}

function alignGrid() {
  const icons = { left: '20%', center: '50%', right: '80%' };
  const iconsY = { top: '20%', middle: '50%', bottom: '80%' };
  const names = { left: 'esquerda', center: 'centro', right: 'direita', top: 'topo', middle: 'meio', bottom: 'base' };
  const grid = h('div.align-grid');
  for (const ay of ['top', 'middle', 'bottom']) {
    for (const ax of ['left', 'center', 'right']) {
      grid.append(h('button.align-btn', {
        type: 'button', 'data-act': 'alignPos', 'data-ax': ax, 'data-ay': ay,
        title: `Alinhar ao ${names[ay]} ${names[ax]} do frame`,
      }, h('span.align-dot', { style: { left: icons[ax], top: iconsY[ay] } })));
    }
  }
  return grid;
}

function transformSection(c) {
  const tr = c.transform;
  const sz = clipSize(c);
  return sec('Transformar',
    row('Posição X', num('transform.x', { step: 1 }), val('transform.x'), kfBtn(c, 'transform.x')),
    row('Posição Y', num('transform.y', { step: 1 }), val('transform.y'), kfBtn(c, 'transform.y')),
    row('Escala', range('transform.scale', 0.02, 5, 0.01), kfBtn(c, 'transform.scale')),
    row('Tamanho',
      h('div.size-row',
        h('input.num.size-num', { type: 'number', min: 4, step: 1, 'data-size': 'w', value: Math.round(sz.w), title: 'Largura (px do projeto)' }),
        h('button.tgl.lock' + (aspectLock ? '.on' : ''), {
          type: 'button', 'data-act': 'aspectLock',
          title: aspectLock ? 'Aspecto travado' : 'Aspecto livre',
        }, icon(aspectLock ? 'lock' : 'lock-open')),
        h('input.num.size-num', { type: 'number', min: 4, step: 1, 'data-size': 'h', value: Math.round(sz.h), title: 'Altura (px do projeto)' }),
      )),
    row('Alinhar', alignGrid()),
    row('Rotação', num('transform.rot', { step: 1 }), '°', kfBtn(c, 'transform.rot')),
    row('Opacidade', range('transform.opacity', 0, 1, 0.01), kfBtn(c, 'transform.opacity')),
    row('Blend', sel('transform.blend', BLEND_MODES)),
    h('div.row.btns',
      h('button.tgl', { 'data-act': 'flipX', 'data-on': tr.mirrorX ? 'on' : '' }, 'Espelhar H'),
      h('button.tgl', { 'data-act': 'flipY', 'data-on': tr.mirrorY ? 'on' : '' }, 'Espelhar V'),
      h('button.tgl', { 'data-act': 'resetTransform' }, 'Resetar'),
      h('button.tgl', { 'data-toggle': 'mask.on', 'data-on': getPath(c, 'mask.on') ? 'on' : '' }, 'Máscara'),
    ),
    c.mask?.on ? h('div.sub',
      row('Forma', sel('mask.shape', [{ value: 'rect', label: 'Retângulo' }, { value: 'ellipse', label: 'Elipse' }])),
      row('X', range('mask.x', 0, 1, 0.005), kfBtn(c, 'mask.x')),
      row('Y', range('mask.y', 0, 1, 0.005), kfBtn(c, 'mask.y')),
      row('Largura', range('mask.w', 0.02, 1, 0.005), kfBtn(c, 'mask.w')),
      row('Altura', range('mask.h', 0.02, 1, 0.005), kfBtn(c, 'mask.h')),
      row('Cantos', range('mask.radius', 0, 300, 1), kfBtn(c, 'mask.radius')),
      row('Suavidade', range('mask.feather', 0, 160, 1), kfBtn(c, 'mask.feather')),
      row('', check('mask.invert', 'Inverter máscara')),
    ) : null,
    h('p.hint', 'Diamante ao lado do atributo = keyframe no playhead. Ao ativar, a linha do atributo aparece na timeline (arraste os diamantes; botão direito para suavizar).'),
  );
}

function adjustSection(c, title = 'Ajustes') {
  const grp = (label, rows) => h('div.adj-group', h('div.adj-title', label), ...rows);
  return sec(title,
    grp('Luz', [
      row('Exposição', range('adjust.exposure', -2, 2, 0.01)),
      row('Contraste', range('adjust.tone', -1, 1, 0.01)),
      row('Highlights', range('adjust.highlights', -1, 1, 0.01)),
      row('Shadows', range('adjust.shadows', -1, 1, 0.01)),
      row('Whites', range('adjust.whites', -1, 1, 0.01)),
      row('Blacks', range('adjust.blacks', -1, 1, 0.01)),
    ]),
    grp('Cor', [
      row('Temperatura', range('adjust.temperature', -1, 1, 0.01)),
      row('Tint', range('adjust.tint', -1, 1, 0.01)),
      row('Vibração', range('adjust.vibrance', -1, 1, 0.01)),
      row('Saturação', range('adjust.saturation', -1, 1, 0.01)),
    ]),
    grp('Detalhe e efeito', [
      row('Sharpen', range('adjust.sharpen', 0, 1, 0.01)),
      row('Clarity', range('adjust.clarity', 0, 1, 0.01)),
      row('Noise', range('adjust.noise', 0, 1, 0.01)),
      row('Fade', range('adjust.fade', 0, 1, 0.01)),
      row('Vignette', range('adjust.vignette', 0, 1, 0.01)),
    ]),
    h('div.row.btns',
      h('button.tgl', { 'data-act': 'presetAdjust', 'data-preset': 'cine' }, 'Cinema'),
      h('button.tgl', { 'data-act': 'presetAdjust', 'data-preset': 'vivid' }, 'Vivo'),
      h('button.tgl', { 'data-act': 'presetAdjust', 'data-preset': 'warm' }, 'Quente'),
      h('button.tgl', { 'data-act': 'resetAdjust' }, 'Reset'),
    ),
  );
}

function filterSection(c, track) {
  return h('div',
    adjustSection(c, 'Ajustes do filtro'),
    sec('Aplicação do filtro',
      row('Afeta', sel('__track.filterMode', [
        { value: 'below', label: 'Todas as camadas abaixo' },
        { value: 'mask', label: 'Só a camada abaixo' },
      ])),
      row('Mix', range('transform.opacity', 0, 1, 0.01)),
      h('p.hint', 'Filtros ficam em camadas rosa. Arraste o clipe para controlar o tempo em que o efeito existe.'),
    ),
  );
}

function animSection(c) {
  const a = c.anim || {};
  return sec('Animações',
    row('Fade in', num('anim.fadeIn', { step: 0.1, min: 0, max: c.dur }), 's'),
    row('Fade out', num('anim.fadeOut', { step: 0.1, min: 0, max: c.dur }), 's'),
    h('div.row.btns',
      h('button.tgl', { 'data-act': 'animPreset', 'data-preset': 'fadeIn' }, 'Fade in'),
      h('button.tgl', { 'data-act': 'animPreset', 'data-preset': 'fadeOut' }, 'Fade out'),
      h('button.tgl', { 'data-act': 'animPreset', 'data-preset': 'fadeBoth' }, 'Fade in+out'),
    ),
    h('div.divider'),
    row('Zoom in', num('anim.zoomIn', { step: 0.1, min: 0 }), 's'),
    row('Zoom out', num('anim.zoomOut', { step: 0.1, min: 0 }), 's'),
    row('Zoom full', num('anim.zoomFull', { step: 0.01, min: 0, max: 1 }), ''),
    h('div.row.btns',
      h('button.tgl', { 'data-act': 'animPreset', 'data-preset': 'zoomIn' }, 'Zoom in'),
      h('button.tgl', { 'data-act': 'animPreset', 'data-preset': 'zoomOut' }, 'Zoom out'),
      h('button.tgl', { 'data-act': 'animPreset', 'data-preset': 'zoomFull' }, 'Zoom full'),
    ),
    (c.type === 'video' || c.type === 'image') ? h('div.divider') : null,
    (c.type === 'video' || c.type === 'image') ? h('div.adj-title', 'Shake') : null,
    (c.type === 'video' || c.type === 'image') ? row('Distância X', range('shake.x', 0, 200, 1)) : null,
    (c.type === 'video' || c.type === 'image') ? row('Distância Y', range('shake.y', 0, 200, 1)) : null,
    (c.type === 'video' || c.type === 'image') ? row('Velocidade', range('shake.speed', 0.5, 20, 0.1)) : null,
    (c.type === 'video' || c.type === 'image') ? row('Motion blur', range('shake.blur', 0, 1, 0.01)) : null,
    (c.type === 'video' || c.type === 'image') ? h('div.row.btns',
      h('button.tgl', { 'data-act': 'shakePreset' }, 'Shake'),
      h('button.tgl', { 'data-act': 'shakeOff' }, 'Sem shake'),
    ) : null,
  );
}

function transitionSection(c) {
  const tin = c.trans?.in, tout = c.trans?.out;
  const types = [
    { value: 'mix', label: 'Fade (mix)' },
    { value: 'black', label: 'Fade to black' },
    { value: 'white', label: 'Fade to white' },
    { value: 'blur', label: 'Blur fade' },
  ];
  return sec('Transições',
    row('Entrada', h('select.sel.full', { 'data-trans': 'in', 'data-trans-kind': 'type' },
      h('option', { value: '' }, '—'),
      types.map((t) => h('option', { value: t.value, selected: tin?.type === t.value }, t.label)))),
    row('Duração', h('input.num', { type: 'number', min: 0, step: 0.1, value: tin?.dur ?? 0.5, 'data-trans': 'in', 'data-trans-kind': 'dur' }), 's'),
    h('div.divider'),
    row('Saída', h('select.sel.full', { 'data-trans': 'out', 'data-trans-kind': 'type' },
      h('option', { value: '' }, '—'),
      types.map((t) => h('option', { value: t.value, selected: tout?.type === t.value }, t.label)))),
    row('Duração', h('input.num', { type: 'number', min: 0, step: 0.1, value: tout?.dur ?? 0.5, 'data-trans': 'out', 'data-trans-kind': 'dur' }), 's'),
  );
}

function audioSection(c, track) {
  return sec('Áudio',
    row('Volume', range('audio.volume', -20, 20, 0.5, { db: true }), kfBtn(c, 'audio.volume')),
    row('Fade in', num('audio.fadeIn', { step: 0.1, min: 0 }), 's'),
    row('Fade out', num('audio.fadeOut', { step: 0.1, min: 0 }), 's'),
    h('div.row', h('span.k', ''), check('audio.muted', 'Mudo')),
    track ? row('Camada', range('__track.volume', -20, 20, 0.5, { db: true })) : null,
    h('p.hint', 'O diamante ao lado do volume anima o ganho do clipe (vale na prévia e na exportação).'),
  );
}

function speedSection(c) {
  return sec('Velocidade & direção',
    row('Velocidade', h('input.num', { type: 'number', min: 0.1, max: 8, step: 0.05, value: c.speed || 1, 'data-speed': '1' }), 'x'),
    h('div.row.btns',
      [0.5, 1, 1.5, 2, 4].map((s) => h('button.tgl', { 'data-act': 'setSpeed', 'data-speed': s }, s + 'x')),
    ),
    h('div.row', h('span.k', ''), check('reverse', 'Reverter (reverse)')),
    h('p.hint', 'Reverse reproduz o vídeo de trás pra frente por seek — em clipes longos pode engasgar. A exportação mantém o resultado.'),
  );
}

function actionsSection(c) {
  return sec('Ações',
    h('div.row.btns',
      h('button.tgl', { 'data-act': 'detachAudio' }, 'Separar áudio'),
      h('button.tgl', { 'data-act': 'duplicate' }, 'Duplicar'),
      h('button.tgl', { 'data-act': 'fitFrame' }, 'Preencher frame'),
    ),
  );
}

function compoundSection(c) {
  const clips = c.sub?.clips?.length || 0;
  const tracks = c.sub?.tracks?.length || 0;
  return sec('Composto',
    h('p.hint', `${clips} clipe${clips === 1 ? '' : 's'} em ${tracks} camada${tracks === 1 ? '' : 's'}. O composto se move, corta e exporta como um clipe único.`),
    h('div.row.btns',
      h('button.tgl', { 'data-act': 'enterCompound' }, 'Abrir composto'),
      h('button.tgl', { 'data-act': 'uncompound' }, 'Desfazer composto'),
    ),
    h('p.hint', 'Abrir (ou duplo clique no clipe) mostra só o conteúdo do composto na timeline. Desfazer devolve os clipes às camadas, recortados pela janela atual.'),
  );
}

function trackSection(tracks) {
  const list = (tracks || []).filter(Boolean);
  const track = list.find((t) => t.id === S.selTrack) || list[0];
  if (!track) return h('div.empty-insp', 'Selecione uma camada');
  const multi = list.length > 1;
  const isGroup = track.type === 'group';
  const isFilter = track.type === 'filter';
  const badge = isGroup ? 'layer' : isFilter ? 'filter' : 'layer';
  return h('div',
    h('div.insp-head',
      h('div.ih-row',
        h('span.badge.' + badge, isGroup ? 'grupo' : isFilter ? 'filter' : 'camada'),
        multi
          ? h('span.ih-multi', `${list.length} camadas`)
          : h('input.ih-name', { value: track.name, 'data-track-p': 'name', 'data-parse': 'str' }),
      ),
      h('div.ih-meta',
        h('span', isGroup ? `${childrenOf(track.id).length} camada(s) no grupo` : isFilter ? 'Camada de filtro' : 'Camada'),
        track.hidden ? h('span.hl', 'oculta') : null,
        track.locked ? h('span.hl', 'travada') : null,
        multi ? h('span.hl', 'edição em lote') : null,
      ),
    ),
    sec(multi ? 'Camadas' : 'Camada',
      row('Blend', h('select.sel.full', { 'data-track-p': 'blend' },
        BLEND_MODES.map((b) => h('option', { value: b, selected: track.blend === b }, b)))),
      row('Opacidade', range('__track.opacity', 0, 1, 0.01)),
      !isFilter ? row('Volume', range('__track.volume', -20, 20, 0.5, { db: true })) : null,
      isFilter ? row('Modo', h('select.sel.full', { 'data-track-p': 'filterMode' },
        h('option', { value: 'below', selected: track.filterMode === 'below' }, 'Todas abaixo'),
        h('option', { value: 'mask', selected: track.filterMode === 'mask' }, 'Só a camada abaixo'))) : null,
      h('div.row.btns',
        h('button.tgl', { 'data-act': 'trackHide', class: track.hidden ? 'on' : null }, track.hidden ? 'Mostrar' : 'Ocultar'),
        h('button.tgl', { 'data-act': 'trackMute', class: track.muted ? 'on' : null }, track.muted ? 'Com som' : 'Silenciar'),
        h('button.tgl', { 'data-act': 'trackLock', class: track.locked ? 'on' : null }, track.locked ? 'Desbloquear' : 'Bloquear'),
      ),
      h('div.divider'),
      h('div.row.btns',
        h('button.tgl', { 'data-act': 'trackUp', disabled: multi, title: 'Mover camada para cima' }, '↑ Subir'),
        h('button.tgl', { 'data-act': 'trackDown', disabled: multi, title: 'Mover camada para baixo' }, '↓ Descer'),
      ),
      h('div.row.btns',
        h('button.tgl', { 'data-act': 'trackGroup', disabled: !list.some((t) => t.type === 'layer') }, 'Agrupar'),
        h('button.tgl', { 'data-act': 'trackUngroup', class: list.some((t) => t.type === 'group' || t.groupId) ? 'on' : null }, 'Desagrupar'),
      ),
      h('div.row.btns',
        h('button.tgl', { 'data-act': 'trackDuplicate', disabled: multi || isGroup }, 'Duplicar'),
        h('button.tgl.danger', { 'data-act': 'trackDelete' }, multi ? `Excluir ${list.length} camadas` : (isGroup ? 'Excluir grupo' : 'Excluir camada')),
      ),
      h('p.hint', isGroup
        ? 'O grupo funciona como pasta: ocultar, silenciar ou travar o grupo vale para as camadas dentro dele.'
        : 'Ctrl/Shift + clique nos nomes das camadas para selecionar várias. Arraste a camada para reordenar (grupo leva as filhas). Botão direito abre o menu de comandos.'),
    ),
  );
}

/* ------------------------------ valores ------------------------------ */
function targetValue(path) {
  if (path.startsWith('__track.')) {
    const t = curTrack();
    return t ? t[path.slice(8)] : null;
  }
  const c = targets()[0];
  if (!c) return null;
  let v = getPath(c, path);
  // com keyframes, o inspetor mostra o valor animado no playhead
  if (KEY_TRACKS.has(path) && hasKeys(c, path)) {
    const local = S.time - c.start;
    if (local >= 0 && local <= c.dur) v = valueAt(c, path, local, v);
  }
  return v;
}

function refreshValues() {
  const c = targets()[0];
  const rangeEl = root.querySelector('[data-meta="range"]');
  const durEl = root.querySelector('[data-meta="dur"]');
  if (c && rangeEl) rangeEl.textContent = `${tc(c.start)} → ${tc(c.start + c.dur)}`;
  if (c && durEl) durEl.textContent = `${c.dur.toFixed(2)}s`;
  if (c) {
    const sz = clipSize(c);
    for (const el of root.querySelectorAll('[data-size]')) {
      if (document.activeElement === el) continue;
      el.value = String(Math.round(el.dataset.size === 'w' ? sz.w : sz.h));
    }
  }
  for (const el of root.querySelectorAll('[data-p],[data-track-p]')) {
    if (document.activeElement === el && el.type !== 'range') continue;
    const path = el.dataset.p || ('__track.' + el.dataset.trackP);
    let v = targetValue(path);
    if (v == null) continue;
    if (el.type === 'checkbox') el.checked = !!v;
    else if (el.type === 'color') {
      const hex = typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : '#000000';
      if (document.activeElement !== el) el.value = hex;
      el.classList.toggle('empty', hex === '#000000' && !(typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)));
      el.dataset.empty = hex === '#000000' && !(typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) ? '1' : '';
    }
    else if (el.type === 'range' || el.type === 'number') {
      if (document.activeElement !== el) el.value = el.dataset.db ? dbOf(v).toFixed(1) : v;
    }
    else el.value = v;
  }
  for (const el of root.querySelectorAll('[data-show]')) {
    const v = targetValue(el.dataset.show);
    if (v == null) continue;
    el.textContent = typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(2)) : v;
  }
  // botões toggle de máscara
  for (const b of root.querySelectorAll('[data-toggle]')) {
    const v = !!targetValue(b.dataset.toggle.replace('__track.', ''));
    b.classList.toggle('on', v);
  }
  for (const b of root.querySelectorAll('[data-act="flipX"],[data-act="flipY"]')) {
    const c = targets()[0];
    const on = b.dataset.act === 'flipX' ? c?.transform.mirrorX : c?.transform.mirrorY;
    b.classList.toggle('on', !!on);
  }
  for (const b of root.querySelectorAll('[data-toggle="mask.on"]')) b.classList.toggle('on', !!c?.mask?.on);
  for (const b of root.querySelectorAll('[data-act="reverse"]')) b.classList.toggle('on', !!c?.reverse);

  // botões de camada (o estado pode mudar pela timeline)
  const tp = curTrack();
  const syncTrackBtn = (act, label, on) => {
    const b = root.querySelector(`[data-act="${act}"]`);
    if (!b) return;
    b.textContent = label;
    b.classList.toggle('on', !!on);
  };
  if (tp) {
    syncTrackBtn('trackHide', tp.hidden ? 'Mostrar' : 'Ocultar', tp.hidden);
    syncTrackBtn('trackMute', tp.muted ? 'Com som' : 'Silenciar', tp.muted);
    syncTrackBtn('trackLock', tp.locked ? 'Desbloquear' : 'Bloquear', tp.locked);
  }
  updateKeyStates();
}

function updateKeyStates() {
  const c = targets()[0];
  if (!c || !root) return;
  const local = S.time - c.start;
  const inside = local >= -0.0001 && local <= c.dur + 0.0001;
  const at = inside ? keysAt(c, clamp(local, 0, c.dur)) : [];
  for (const btn of root.querySelectorAll('[data-kf-btn]')) {
    const path = btn.dataset.kfBtn;
    const n = (c.keys?.[path] || []).length;
    const on = at.some((x) => x.path === path);
    btn.classList.toggle('has', n > 0);
    btn.classList.toggle('on', on);
    btn.title = n
      ? `${KEY_LABELS[path] || path} · ${n} keyframe(s)${on ? ' · no playhead' : ''}`
      : `Criar keyframe de ${KEY_LABELS[path] || path} no playhead`;
  }
}

function applyPath(path, v) {
  if (path.startsWith('__track.')) {
    const ids = trackIds();
    if (!ids.length) return;
    for (const id of ids) {
      const t = trackById(id);
      if (t) t[path.slice(8)] = v;
    }
    touch('track');
    emit('restructure');
    return;
  }
  const cs = targets();
  let newKey = false;
  for (const c of cs) {
    setPath(c, path, v);
    // auto-keyframe: a propriedade já animada ganha um keyframe no playhead
    if (ANIMATABLE.has(path) && hasKeys(c, path)) {
      const local = S.time - c.start;
      if (local >= 0 && local <= c.dur) {
        const n0 = c.keys?.[path]?.length || 0;
        setKey(c, path, local, v);
        if ((c.keys?.[path]?.length || 0) !== n0) newKey = true;
      }
    }
  }
  if (cs.length) {
    touch('edit');
    if (newKey) emit('restructure');
    if (path === 'transform.blend' || path === 'mask.on') emit('selection', true);
  }
}

function onInput(e) {
  const el = e.target;
  if (el.dataset.size) {
    applySize(el.dataset.size, parseFloat(el.value));
    return;
  }
  if (el.dataset.kfEase) {
    if (e.type !== 'change') return;
    const c = targets()[0];
    if (!c) return;
    const local = clamp(S.time - c.start, 0, c.dur);
    const at = keysAt(c, local);
    if (!at.length) return;
    snapshot();
    for (const x of at) x.key.e = el.value;
    touch('key');
    return;
  }
  if (el.dataset.trans) {
    const c = targets()[0];
    if (!c) return;
    c.trans ||= { in: null, out: null };
    const side = el.dataset.trans, kind = el.dataset.transKind;
    if (kind === 'type') {
      if (!el.value) c.trans[side] = null;
      else c.trans[side] = { type: el.value, dur: c.trans[side]?.dur ?? 0.5 };
    } else {
      if (c.trans[side]) c.trans[side].dur = Math.max(0, parseFloat(el.value) || 0);
    }
    touch('trans');
    return;
  }
  if (el.dataset.speed) {
    setSpeed(parseFloat(el.value));
    return;
  }
  const path = el.dataset.p || (el.dataset.trackP ? '__track.' + el.dataset.trackP : null);
  if (!path) return;
  let v;
  if (el.type === 'checkbox') v = el.checked;
  else if (el.dataset.db) v = fromDb(parseFloat(el.value));
  else if (el.type === 'number' || el.type === 'range' || el.dataset.parse === 'num') v = parseFloat(el.value);
  else v = el.value;
  if (typeof v === 'number' && Number.isNaN(v)) return;
  if (el.type === 'range' && typeof v === 'number') {
    const snapped = snapNeutral(path, v, parseFloat(el.step) || 0.01);
    if (snapped !== v) { v = snapped; el.value = String(v); }
  }
  applyPath(path, v);
  const show = root.querySelector(`[data-show="${path}"]`);
  if (show && typeof v === 'number') show.textContent = Number.isInteger(v) ? v : v.toFixed(2);
}

function setSpeed(sp) {
  const c = targets()[0];
  if (!c) return;
  sp = clamp(sp, 0.1, 8);
  const old = c.speed || 1;
  const srcLen = c.dur * old;
  const oldDur = c.dur;
  c.speed = sp;
  let nd = srcLen / sp;
  const maxD = maxDurFor(c);
  c.dur = clamp(nd, 0.1, Math.min(maxD, 1e9));
  // keyframes acompanham a nova duração
  if (c.keys && oldDur > 0) scaleKeyTimes(c, c.dur / oldDur);
  emit('restructure');
  touch('speed');
  renderInspector(true);
}

function handleTrackAct(act) {
  const ids = trackIds();
  if (!ids.length) return;
  const tracks = ids.map(trackById).filter(Boolean);
  snapshot();
  if (act === 'trackDelete') {
    if (!deleteTracks(ids)) S.history.pop();
    return;
  }
  if (act === 'trackGroup') {
    const g = groupTracks(ids);
    if (g) selectTracks([g.id], g.id);
    touch('track');
  } else if (act === 'trackUngroup') {
    if (ungroupTracks(ids)) touch('track');
    else S.history.pop();
  } else if (act === 'trackDuplicate') {
    const made = tracks.filter((t) => t.type === 'layer').map((t) => duplicateTrack(t.id)).filter(Boolean);
    if (made.length) selectTracks(made.map((t) => t.id), made[0].id);
    else S.history.pop();
  } else if (act === 'trackUp' || act === 'trackDown') {
    const primary = tracks.find((t) => t.id === S.selTrack) || tracks[0];
    if (primary && moveTrackOrder(primary.id, act === 'trackUp' ? -1 : 1)) {
      touch('track');
      renderInspector(true);
    } else S.history.pop();
    return;
  } else {
    const prop = act === 'trackHide' ? 'hidden' : act === 'trackMute' ? 'muted' : 'locked';
    toggleTrackProp(ids, prop);
    touch('track');
  }
  renderInspector(true);
}

function onClick(e) {
  const clearBtn = e.target.closest('[data-clear]');
  if (clearBtn) {
    snapshot();
    for (const c of targets()) setPath(c, clearBtn.dataset.clear, '');
    touch('edit');
    renderInspector(true);
    return;
  }
  const kchip = e.target.closest('[data-key]');
  if (kchip) {
    const c = targets()[0];
    if (!c) return;
    const local = S.time - c.start;
    if (local < -0.0001 || local > c.dur + 0.0001) return;
    const path = kchip.dataset.key;
    const t = clamp(local, 0, c.dur);
    snapshot();
    if (keyIndexAt(c, path, t) >= 0) removeKeyAt(c, path, t);
    else setKey(c, path, t, targetValue(path) ?? getPath(c, path), 'linear');
    touch('key');
    renderInspector(true);
    return;
  }
  const b = e.target.closest('[data-act],[data-toggle]');
  if (!b) return;
  const c = targets()[0];
  const act = b.dataset.act;
  if (act?.startsWith('track')) { handleTrackAct(act); return; }
  if (b.dataset.toggle) {
    if (!c) return;
    snapshot();
    const path = b.dataset.toggle;
    setPath(c, path, !getPath(c, path));
    if (targets().length > 1) for (const o of targets()) setPath(o, path, getPath(c, path));
    touch('edit');
    renderInspector(true);
    return;
  }
  if (!c && !['track'].includes(act)) return;
  snapshot();
  switch (act) {
    case 'flipX': case 'flipY': {
      const key = act === 'flipX' ? 'mirrorX' : 'mirrorY';
      const v = !targets()[0].transform[key];
      for (const o of targets()) o.transform[key] = v;
      break;
    }
    case 'resetTransform':
      for (const o of targets()) o.transform = { ...o.transform, x: 0, y: 0, scale: 1, rot: 0, opacity: 1 };
      break;
    case 'resetAdjust':
      for (const o of targets()) o.adjust = {
        brightness: 1, contrast: 1, saturate: 1, hue: 0, blur: 0, sepia: 0, gray: 0, invert: 0,
        exposure: 0, tone: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
        temperature: 0, tint: 0, vibrance: 0, saturation: 0,
        sharpen: 0, clarity: 0, noise: 0, fade: 0, vignette: 0,
      };
      break;
    case 'presetAdjust': {
      const neutral = {
        brightness: 1, contrast: 1, saturate: 1, hue: 0, blur: 0, sepia: 0, gray: 0, invert: 0,
        exposure: 0, tone: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0,
        temperature: 0, tint: 0, vibrance: 0, saturation: 0,
        sharpen: 0, clarity: 0, noise: 0, fade: 0, vignette: 0,
      };
      const P = {
        cine: { exposure: -0.12, tone: 0.14, highlights: -0.18, blacks: 0.12, saturation: -0.08, temperature: 0.08, vignette: 0.15 },
        vivid: { exposure: 0.05, tone: 0.1, vibrance: 0.38, saturation: 0.12, clarity: 0.1 },
        warm: { temperature: 0.32, tint: 0.04, tone: 0.05, saturation: 0.08, shadows: 0.05 },
      }[b.dataset.preset] || {};
      for (const o of targets()) Object.assign(o.adjust, neutral, P);
      break;
    }
    case 'shakePreset':
      for (const o of targets()) o.shake = { ...(o.shake || {}), x: 14, y: 10, speed: 9, blur: 0.35 };
      break;
    case 'shakeOff':
      for (const o of targets()) o.shake = { ...(o.shake || {}), x: 0, y: 0, blur: 0 };
      break;
    case 'animPreset': {
      const p = b.dataset.preset;
      for (const o of targets()) {
        const a = { fadeIn: 0, fadeOut: 0, zoomIn: 0, zoomOut: 0, zoomFull: 0 };
        const d = Math.min(0.8, o.dur / 3);
        if (p === 'fadeIn') a.fadeIn = d;
        if (p === 'fadeOut') a.fadeOut = d;
        if (p === 'fadeBoth') { a.fadeIn = d; a.fadeOut = d; }
        if (p === 'zoomIn') a.zoomIn = Math.min(1, o.dur / 2);
        if (p === 'zoomOut') a.zoomOut = Math.min(1, o.dur / 2);
        if (p === 'zoomFull') a.zoomFull = 0.15;
        o.anim = a;
      }
      break;
    }
    case 'aspectLock':
      aspectLock = !aspectLock;
      renderInspector(true);
      return;
    case 'alignPos': {
      const ax = b.dataset.ax, ay = b.dataset.ay;
      const p = S.project;
      if (!targets().length) return;
      snapshot();
      for (const o of targets()) {
        const bb = clipBBox(o);
        if (!bb) continue;
        const dx = ax === 'left' ? -bb.x : ax === 'center' ? p.width / 2 - (bb.x + bb.w / 2) : p.width - (bb.x + bb.w);
        const dy = ay === 'top' ? -bb.y : ay === 'middle' ? p.height / 2 - (bb.y + bb.h / 2) : p.height - (bb.y + bb.h);
        const nx = Math.round((o.transform.x || 0) + dx);
        const ny = Math.round((o.transform.y || 0) + dy);
        o.transform.x = nx;
        o.transform.y = ny;
        const local = clamp(S.time - o.start, 0, o.dur);
        if (hasKeys(o, 'transform.x')) setKey(o, 'transform.x', local, nx);
        if (hasKeys(o, 'transform.y')) setKey(o, 'transform.y', local, ny);
      }
      touch('edit');
      renderInspector(true);
      return;
    }
    case 'setSpeed': setSpeed(parseFloat(b.dataset.speed)); return;
    case 'enterCompound':
      enterCompound(c.id);
      return;
    case 'uncompound': {
      const n = decomposeCompound(c);
      if (n) toast(`${n} clipe${n === 1 ? '' : 's'} restaurado${n === 1 ? '' : 's'}`);
      return;
    }
    case 'detachAudio':
      splitAudioClip(c);
      touch('detach');
      renderInspector(true);
      return;
    case 'duplicate': {
      const copy = JSON.parse(JSON.stringify(c));
      copy.id = 'c_' + Math.random().toString(36).slice(2, 9);
      copy.start = c.start + c.dur;
      copy.linkedId = null;
      scopeClips().push(copy);
      break;
    }
    case 'fitFrame': {
      for (const o of targets()) { o.transform.scale = 1; o.transform.x = 0; o.transform.y = 0; }
      break;
    }
  }
  touch('edit');
  emit('restructure');
  renderInspector(true);
}
