import {
  S, projectDuration, clipsOf, clipById, trackById, select, selectTracks, clearSelection,
  touch, snapshot, maxDurFor, addTrack,
  groupOf, childrenOf, trackHidden, trackLocked, deleteTracks, duplicateTrack,
  trackVolume, trackMuted, crossfadeMul, xfadeCurve, XFADE_CURVES,
  groupTracks, ungroupTracks, toggleTrackProp, hasClipboard, copySelection, pasteClipboard,
  duplicateSelection, deleteAnySelection, selectAllClips, splitAudioClip, moveTrackOrder,
  reorderTrack, makeCompound, decomposeCompound, isCompound,
  scopeTracks, scopeClips, scopeChain, enterCompound, setScopeDepth, shiftCompoundContent,
} from './state.js';
import { assets, thumbOf, disposeElement, frameURL } from './media.js';
import { seek } from './playback.js';
import { emit } from './bus.js';
import { h, icon, clamp, tc, uid, getPath } from './util.js';
import {
  KEY_LABELS, KEY_PATHS, EASES, keysAt, removeKey, shiftKeys,
  anyKeys, hasKeys, valueAt, setKey, removeKeyAt, keyIndexAt, volumeAt,
} from './keyframes.js';
import { openMenu } from './contextmenu.js';
import { openCurveEditor } from './curveeditor.js';
import { addTextClip, toast } from './panels.js';

const RULER_H = 26;
export const LANE_H = 54;
const FILTER_H = 30;
const GROUP_H = 38;
const FRAME_W = 72;   // largura de cada frame do filmstrip na timeline (px)

let headsEl, bodyEl, canvasEl, lanesEl, playheadEl, rulerEl, rulerCtx, snapEl;
let laneEls = new Map(); // trackId -> {lane, head}
let clipEls = new Map(); // clipId -> el
let thumbQueue = new Set();

export function initTimeline() {
  headsEl = document.getElementById('heads');
  bodyEl = document.getElementById('tlBody');
  canvasEl = document.getElementById('tlCanvas');
  lanesEl = document.getElementById('lanes');
  playheadEl = document.getElementById('playhead');
  rulerEl = document.getElementById('rulerCanvas');

  rulerCtx = rulerEl.getContext('2d');
  snapEl = h('div.snapline');
  canvasEl.append(snapEl);

  bodyEl.addEventListener('scroll', () => {
    headsEl.scrollTop = bodyEl.scrollTop;
    drawRuler();
    scheduleFilmRefresh();
    scheduleWaveScroll();
  });

  bodyEl.addEventListener('wheel', (e) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      zoomBy(e.deltaY > 0 ? 1 / 1.12 : 1.12, e.clientX);
    }
  }, { passive: false });

  lanesEl.addEventListener('pointerdown', onDown);
  lanesEl.addEventListener('contextmenu', onLaneMenu);
  document.getElementById('ruler').addEventListener('pointerdown', onRulerDown);

  // área vazia abaixo das camadas: continua movendo o playhead
  canvasEl.addEventListener('pointerdown', (e) => {
    if (e.button === 2) return;
    if (e.target.closest('.lanes') || e.target.closest('.ruler')) return;
    e.preventDefault();
    const move = (ev) => seek(snapPlayhead(timeFromClientX(ev.clientX)));
    move(e);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  new ResizeObserver(() => { drawRuler(); scheduleFilmRefresh(); }).observe(bodyEl);
}

export function laneHeight(track) {
  if (track.type === 'group') return GROUP_H;
  return track.type === 'filter' ? FILTER_H : LANE_H;
}

/* ------------------------------ escopo ------------------------------ */
/** Barra de navegação do composto aberto (Projeto › Composto › …). */
function renderScopeBar() {
  const bar = document.getElementById('scopeBar');
  if (!bar) return;
  const chain = scopeChain();
  bar.innerHTML = '';
  bar.hidden = !chain.length;
  if (!chain.length) return;
  const seg = (label, depth, current, back) => {
    const b = h('button.scope-seg' + (current ? '.on' : '') + (back ? '.back' : ''), {
      type: 'button',
      title: current ? 'Editando agora' : back ? 'Voltar um nível (Esc)' : 'Ir para este nível',
    }, label);
    if (!current) b.addEventListener('click', () => setScopeDepth(depth));
    return b;
  };
  bar.append(seg('‹', chain.length - 1, false, true));
  bar.append(seg('Projeto', 0, false, false));
  chain.forEach((c, i) => {
    bar.append(h('span.scope-sep', '›'));
    bar.append(seg(c.name || 'Composto', i + 1, i === chain.length - 1, false));
  });
}

/* ------------------------------- render ------------------------------- */
export function renderTimeline() {
  const p = S.project;
  if (!p) return;
  renderScopeBar();
  const dur = projectDuration();
  const viewW = bodyEl.clientWidth || 800;
  const width = Math.max(viewW, (dur + 8) * S.pps);
  canvasEl.style.width = width + 'px';
  // a régua é virtualizada: o canvas cobre só a janela visível
  drawRuler();
  // faixas alternadas por frame nas áreas vazias (só quando dá para ver)
  const fw = S.pps / (S.project?.fps || 30);
  lanesEl.style.backgroundImage = fw >= 8
    ? `repeating-linear-gradient(90deg, rgba(255,255,255,.016) 0 ${fw}px, transparent ${fw}px ${fw * 2}px)`
    : '';
  drawRuler();
  buildTracks();
  buildClips();
  buildCrossfades();
  refreshGroupSpans();
  syncSelection();
  updatePlayhead();
}

function buildTracks() {
  const p = S.project;
  headsEl.innerHTML = '';
  headsEl.append(h('div.th-spacer'));
  lanesEl.innerHTML = '';
  laneEls = new Map();
  const kf = kfRowsInfo();
  kfRowClipId = kf?.clip.id || null;
  let top = 0;
  for (const track of scopeTracks()) {
    const parent = groupOf(track);
    // camadas dentro de um grupo recolhido continuam existindo, mas não ocupam lane
    if (parent?.collapsed) continue;
    const hgt = laneHeight(track);
    const lane = h('div.lane', { dataset: { track: track.id }, style: { top: top + 'px', height: hgt + 'px' } });
    lane.classList.add('t-' + track.type);
    if (track.kind === 'transcript') lane.classList.add('t-transcript');
    if (parent) lane.classList.add('child');
    if (track.type === 'group') lane.append(h('div.group-span'));
    lanesEl.append(lane);

    const head = h('div.th', {
      dataset: { track: track.id },
      style: { height: hgt + 'px' },
      class: [track.type === 'filter' ? 'filter' : '', track.type === 'group' ? 't-group' : '', track.kind === 'transcript' ? 't-transcript' : '', parent ? 'child' : ''].filter(Boolean).join(' '),
    });
    const btns = h('div.th-btns');
    let chev = null;
    if (track.type === 'group') {
      chev = iconBtn(() => {
        snapshot();
        track.collapsed = !track.collapsed;
        touch('track');
        renderTimeline();
      });
      setMini(chev, track.collapsed ? 'i-chev-r' : 'i-chev-d', track.collapsed ? 'Expandir grupo' : 'Recolher grupo', 'on');
      btns.append(chev);
    }
    const eye = iconBtn(() => { snapshot(); track.hidden = !track.hidden; touch('track'); paint(); });
    const vol = iconBtn(() => { snapshot(); track.muted = !track.muted; touch('track'); paint(); });
    const lock = iconBtn(() => { snapshot(); track.locked = !track.locked; touch('track'); paint(); });
    const del = iconBtn(() => {
      snapshot();
      const n = deleteTracks([track.id]);
      if (n) toast(track.type === 'group' ? 'Grupo excluído' : `Camada "${track.name}" excluída`);
    });
    setMini(del, 'i-trash', track.type === 'group' ? 'Excluir grupo e conteúdo' : 'Excluir camada', '');
    del.classList.add('th-x');
    btns.append(eye, vol, lock, del);

    function paint() {
      const effHidden = trackHidden(track);
      head.classList.toggle('is-hidden', !!track.hidden);
      head.classList.toggle('is-group-hidden', !track.hidden && !!effHidden);
      head.classList.toggle('is-locked', trackLocked(track));
      head.classList.toggle('is-muted', !!track.muted && !track.hidden);
      lane.classList.toggle('is-hidden', effHidden);
      lane.classList.toggle('is-locked', trackLocked(track));
      setMini(eye, track.hidden ? 'i-eye-off' : 'i-eye', track.hidden ? 'Mostrar camada' : 'Ocultar camada', track.hidden ? 'off' : '');
      setMini(vol, track.muted ? 'i-vol-off' : 'i-vol', track.muted ? 'Ativar som' : 'Silenciar camada', track.muted ? 'off' : '');
      setMini(lock, track.locked ? 'i-lock' : 'i-lock-open', track.locked ? 'Desbloquear camada' : 'Bloquear camada', track.locked ? 'locked' : '');
      if (chev) setMini(chev, track.collapsed ? 'i-chev-r' : 'i-chev-d', track.collapsed ? 'Expandir grupo' : 'Recolher grupo', 'on');
    }
    head.append(
      h('div.th-top',
        h('span.th-dot'),
        h('span.th-name', { title: track.name }, track.name),
        btns,
      ),
    );
    paint();
    if (track.type === 'group') {
      const n = childrenOf(track.id).length;
      head.append(h('div.th-sub', h('span.th-meta', `${n} camada${n === 1 ? '' : 's'}${track.collapsed ? ' · recolhido' : ''}`)));
    } else if (track.type !== 'filter') {
      head.append(h('div.th-sub', h('span.th-meta', `${track.blend} · ${Math.round((track.opacity ?? 1) * 100)}%`)));
    } else {
      head.append(h('div.th-sub', h('span.th-meta', track.filterMode === 'mask' ? 'só a camada abaixo' : 'todas abaixo')));
    }
    head.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.mini') || e.button !== 0) return;
      e.preventDefault();
      const multi = e.ctrlKey || e.metaKey || e.shiftKey;
      if (multi) {
        const set = new Set(S.selTracks);
        if (set.has(track.id)) set.delete(track.id);
        else set.add(track.id);
        if (set.size) selectTracks([...set], track.id);
        else clearSelection();
      } else {
        selectTracks([track.id], track.id);
        startHeadDrag(e, track);
      }
    });
    head.addEventListener('dblclick', (e) => {
      if (e.target.closest('.mini')) return;
      renameTrack(track);
    });
    head.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!S.selTracks.includes(track.id)) selectTracks([track.id], track.id);
      openTrackMenu(e, track);
    });
    headsEl.append(head);
    laneEls.set(track.id, { lane, head, track });
    top += hgt;
    if (kf && track.id === kf.trackId) top = buildKeyframeRows(top, kf);
  }
  canvasEl.style.setProperty('--lanes-h', top + 'px');
  lanesEl.style.height = top + 'px';
}

/* --------------------------- keyframes na timeline --------------------------- */
const KF_HEAD_H = 20;
const KF_ROW_H = 22;

function keyRowClip() {
  const id = S.sel[0];
  const clip = id ? clipById(id) : null;
  if (!clip || !anyKeys(clip)) return null;
  const track = trackById(clip.trackId);
  if (!track) return null;
  if (groupOf(track)?.collapsed) return null;
  return clip;
}

function fmtKeyVal(path, v) {
  if (typeof v !== 'number' || !isFinite(v)) return '';
  if (path === 'transform.opacity' || path === 'audio.volume') return Math.round(v * 100) + '%';
  if (path === 'transform.scale') return v.toFixed(2) + '×';
  if (path === 'transform.rot') return Math.round(v) + '°';
  return String(Math.round(v * 10) / 10);
}

/** Linhas de keyframe do clipe selecionado (só os atributos ativados). */
function kfRowsInfo() {
  const clip = keyRowClip();
  if (!clip) return null;
  const props = KEY_PATHS.filter((p) => hasKeys(clip, p));
  if (!props.length) return null;
  return { clip, trackId: clip.trackId, props, height: KF_HEAD_H + props.length * KF_ROW_H };
}

/** Cria as linhas de keyframe de um atributo por vez, logo abaixo da camada do clipe. */
let kfRowClipId = null;
function buildKeyframeRows(top, kf) {
  const { clip, props } = kf;

  const section = h('div.kfh-section', { style: { height: KF_HEAD_H + 'px' } },
    h('span.kfh-title', h('span.kfh-clip', clip.name || 'clipe'), ' · keyframes'));
  headsEl.append(section);
  const sectionLane = h('div.kfl-section', { style: { top: top + 'px', height: KF_HEAD_H + 'px' } });
  lanesEl.append(sectionLane);
  top += KF_HEAD_H;

  for (const path of props) {
    const local = clamp(S.time - clip.start, -1, clip.dur + 1);
    const inside = S.time >= clip.start - 1e-4 && S.time <= clip.start + clip.dur + 1e-4;
    const atKey = inside && keyIndexAt(clip, path, local) >= 0;
    const val = valueAt(clip, path, clamp(local, 0, clip.dur), getPath(clip, path));

    const toggle = h('button.kf-toggle' + (atKey ? '.on' : ''), {
      type: 'button',
      title: atKey ? 'Remover keyframe no playhead' : 'Criar keyframe no playhead',
    }, icon('key'));
    toggle.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!inside) { toast('Posicione o playhead sobre o clipe'); return; }
      snapshot();
      if (keyIndexAt(clip, path, local) >= 0) removeKeyAt(clip, path, local);
      else setKey(clip, path, local, val, 'linear');
      touch('key');
      emit('restructure');
    });

    const head = h('div.kfh', { dataset: { kfrow: path }, style: { height: KF_ROW_H + 'px' } },
      h('div.kfh-top',
        toggle,
        h('span.kfh-name', KEY_LABELS[path] || path),
        h('span.kfh-val', { 'data-kfval': path }, fmtKeyVal(path, val)),
        h('button.kf-x', { type: 'button', title: 'Remover animação deste atributo' }, '×'),
      ),
    );
    head.querySelector('.kf-x').addEventListener('click', (e) => {
      e.stopPropagation();
      snapshot();
      delete clip.keys[path];
      touch('key');
      renderTimeline();
      toast('Animação removida: ' + (KEY_LABELS[path] || path));
    });
    head.addEventListener('contextmenu', (e) => openRowMenu(e, clip, path));
    headsEl.append(head);

    const lane = h('div.kfl', { dataset: { kfrow: path }, style: { top: top + 'px', height: KF_ROW_H + 'px' } });
    lane.append(h('div.kfl-line'));
    for (const key of clip.keys[path]) {
      const k = key;
      const node = h('button.kfd', { type: 'button', title: (KEY_LABELS[path] || path) + ' · ' + tc(clip.start + k.t) });
      node.style.left = (clip.start + clamp(k.t, 0, clip.dur)) * S.pps + 'px';
      node.dataset.t = String(k.t);
      node.addEventListener('pointerdown', (e) => onRowKeyDown(e, clip, path, k, node));
      node.addEventListener('contextmenu', (e) => openRowKeyMenu(e, clip, path, k));
      lane.append(node);
    }
    lane.addEventListener('pointerdown', (e) => onRowLaneDown(e, clip, path, lane));
    lane.addEventListener('dblclick', (e) => {
      if (e.target.closest('.kfd')) return;
      const t = clamp(timeFromClientX(e.clientX) - clip.start, 0, clip.dur);
      snapshot();
      setKey(clip, path, t, valueAt(clip, path, t, getPath(clip, path)), 'linear');
      touch('key');
      emit('restructure');
    });
    lane.addEventListener('contextmenu', (e) => openRowMenu(e, clip, path));
    lanesEl.append(lane);
    top += KF_ROW_H;
  }
  return top;
}

function onRowLaneDown(e, clip, path, lane) {
  if (e.button === 2 || e.target.closest('.kfd')) return;
  e.preventDefault();
  e.stopPropagation();
  const seekFrom = (ev) => seek(clamp(snapPlayhead(timeFromClientX(ev.clientX)), clip.start, clip.start + clip.dur));
  seekFrom(e);
  const move = (ev) => seekFrom(ev);
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

let rowKeyDrag = null;

function onRowKeyDown(e, clip, path, key, node) {
  if (e.button === 2) return;
  e.preventDefault();
  e.stopPropagation();
  if (!S.sel.includes(clip.id)) select([clip.id], clip.trackId);
  snapshot();
  seek(clip.start + key.t);
  rowKeyDrag = { clip, path, key, node, x0: e.clientX, t0: key.t, moved: false };
  window.addEventListener('pointermove', onRowKeyMove);
  window.addEventListener('pointerup', onRowKeyUp);
}

function onRowKeyMove(e) {
  if (!rowKeyDrag) return;
  const { clip, path, key, node } = rowKeyDrag;
  if (Math.abs(e.clientX - rowKeyDrag.x0) > 2) rowKeyDrag.moved = true;
  const fps = S.project?.fps || 30;
  let nt = clamp(rowKeyDrag.t0 + (e.clientX - rowKeyDrag.x0) / S.pps, 0, clip.dur);
  nt = Math.round(nt * fps) / fps;
  nt = Math.round(nt * 1000) / 1000;
  key.t = nt;
  const arr = clip.keys[path];
  if (arr) arr.sort((a, b) => a.t - b.t);
  node.style.left = (clip.start + nt) * S.pps + 'px';
  seek(clip.start + nt);
}

function onRowKeyUp() {
  window.removeEventListener('pointermove', onRowKeyMove);
  window.removeEventListener('pointerup', onRowKeyUp);
  if (!rowKeyDrag) return;
  if (rowKeyDrag.moved) {
    touch('key');
    renderTimeline();
  } else S.history.pop();
  rowKeyDrag = null;
}

function openRowMenu(e, clip, path) {
  e.preventDefault();
  e.stopPropagation();
  if (!S.sel.includes(clip.id)) select([clip.id], clip.trackId);
  const local = clamp(S.time - clip.start, 0, clip.dur);
  const inside = S.time >= clip.start - 1e-4 && S.time <= clip.start + clip.dur + 1e-4;
  const idx = inside ? keyIndexAt(clip, path, local) : -1;
  const label = KEY_LABELS[path] || path;
  const at = inside ? keysAt(clip, local).filter((x) => x.path === path) : [];
  const times = (clip.keys?.[path] || []).map((k) => k.t).sort((a, b) => a - b);
  const prevT = times.filter((t) => t < local - 1e-3).pop();
  const nextT = times.find((t) => t > local + 1e-3);
  const eases = EASES.map((es) => ({
    label: 'Suavização · ' + es.label,
    icon: 'key',
    checked: at.length > 0 && at.every((x) => (x.key.e || 'linear') === es.value),
    disabled: !at.length,
    action: () => {
      snapshot();
      for (const x of at) x.key.e = es.value;
      touch('key');
      renderTimeline();
    },
  }));
  openMenu(e.clientX, e.clientY, [
    {
      label: 'Adicionar keyframe no playhead', icon: 'key', disabled: !inside || idx >= 0,
      action: () => {
        snapshot();
        setKey(clip, path, local, valueAt(clip, path, local, getPath(clip, path)), 'linear');
        touch('key');
        emit('restructure');
      },
    },
    {
      label: 'Excluir keyframe no playhead', icon: 'trash', disabled: idx < 0,
      action: () => {
        snapshot();
        removeKeyAt(clip, path, local);
        touch('key');
        emit('restructure');
      },
    },
    { separator: true },
    {
      label: 'Keyframe anterior', icon: 'key', shortcut: '◀',
      disabled: prevT == null,
      action: () => seek(clip.start + prevT),
    },
    {
      label: 'Próximo keyframe', icon: 'key', shortcut: '▶',
      disabled: nextT == null,
      action: () => seek(clip.start + nextT),
    },
    { separator: true },
    ...eases,
    { separator: true },
    {
      label: `Remover animação de ${label}`, icon: 'trash', danger: true,
      action: () => {
        snapshot();
        delete clip.keys[path];
        touch('key');
        renderTimeline();
        toast('Animação removida: ' + label);
      },
    },
  ]);
}

function openRowKeyMenu(e, clip, path, key) {
  e.preventDefault();
  e.stopPropagation();
  const t = key.t;
  const label = KEY_LABELS[path] || path;
  const eases = EASES.map((es) => ({
    label: 'Suavização · ' + es.label,
    icon: 'key',
    checked: (key.e || 'linear') === es.value,
    action: () => {
      snapshot();
      key.e = es.value;
      touch('key');
      renderTimeline();
    },
  }));
  openMenu(e.clientX, e.clientY, [
    { label: `${label} · ${tc(clip.start + t)}`, icon: 'key', disabled: true },
    ...eases,
    {
      label: 'Curva personalizada…', icon: 'key',
      action: () => openCurveEditor(key, () => renderTimeline()),
    },
    { separator: true },
    {
      label: 'Excluir keyframe', icon: 'trash', danger: true,
      action: () => {
        snapshot();
        removeKey(clip, path, key);
        touch('key');
        renderTimeline();
      },
    },
  ]);
}

/** Atualiza os valores das linhas de keyframe sem reconstruir a timeline. */
export function updateKeyRowValues() {
  if (!headsEl) return;
  const clip = keyRowClip();
  if (!clip) return;
  const local = clamp(S.time - clip.start, 0, clip.dur);
  const inside = S.time >= clip.start - 1e-4 && S.time <= clip.start + clip.dur + 1e-4;
  for (const row of headsEl.querySelectorAll('[data-kfrow]')) {
    const path = row.dataset.kfrow;
    if (!hasKeys(clip, path)) continue;
    const v = valueAt(clip, path, local, getPath(clip, path));
    const val = row.querySelector('[data-kfval]');
    if (val) val.textContent = fmtKeyVal(path, v);
    const tg = row.querySelector('.kf-toggle');
    if (tg) tg.classList.toggle('on', inside && keyIndexAt(clip, path, local) >= 0);
  }
}

/** As linhas de keyframe existem só para o clipe selecionado. */
let kfRowRaf = 0;
export function syncKeyRows() {
  if (!headsEl || kfRowRaf) return;
  kfRowRaf = requestAnimationFrame(() => {
    kfRowRaf = 0;
    const clip = keyRowClip();
    const id = clip?.id || null;
    if (id !== kfRowClipId) renderTimeline();
    else updateKeyRowValues();
  });
}

/* ------------------------------- reordenar ------------------------------- */
let headDrag = null;
const TH_DRAG = 4;

function clearDropMarks() {
  for (const el of headsEl.querySelectorAll('.th.drop-before,.th.drop-after')) {
    el.classList.remove('drop-before', 'drop-after');
  }
}

function startHeadDrag(e, track) {
  if (headDrag) return;
  const sx = e.clientX, sy = e.clientY;
  const head = e.currentTarget;
  let active = false;
  const move = (ev) => {
    if (!active) {
      if (Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < TH_DRAG) return;
      active = true;
      headDrag = { id: track.id, drop: null };
      head.classList.add('dragging');
      document.body.classList.add('head-dragging');
    }
    updateDropMark(ev.clientY);
  };
  const finish = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    head.classList.remove('dragging');
    document.body.classList.remove('head-dragging');
    clearDropMarks();
    const d = headDrag;
    headDrag = null;
    if (!active || !d?.drop) return;
    snapshot();
    if (reorderTrack(track.id, d.drop.id, d.drop.after)) {
      touch('track');
      renderTimeline();
      toast('Camada movida');
    } else {
      S.history.pop();
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
}

function updateDropMark(clientY) {
  if (!headDrag) return;
  const heads = [...headsEl.querySelectorAll('.th[data-track]')];
  let target = null, after = false;
  for (const el of heads) {
    const r = el.getBoundingClientRect();
    if (clientY < r.top) { target = el; after = false; break; }
    if (clientY <= r.bottom) { target = el; after = clientY > r.top + r.height / 2; break; }
  }
  if (!target && heads.length) { target = heads[heads.length - 1]; after = true; }
  clearDropMarks();
  headDrag.drop = null;
  if (!target) return;
  const t = trackById(target.dataset.track);
  if (!t || t.id === headDrag.id || t.groupId === headDrag.id) return;
  target.classList.add(after ? 'drop-after' : 'drop-before');
  headDrag.drop = { id: t.id, after };
}

/* ------------------------------- renomear ------------------------------- */
function renameTrack(track) {
  const head = laneEls.get(track.id)?.head;
  const nameEl = head?.querySelector('.th-name');
  if (!nameEl) return;
  const inp = h('input.th-rename', { value: track.name, spellcheck: 'false' });
  nameEl.replaceWith(inp);
  inp.focus();
  inp.select();
  let closed = false;
  const done = (commit) => {
    if (closed) return;
    closed = true;
    const v = inp.value.trim();
    if (commit && v && v !== track.name) { snapshot(); track.name = v; touch('track'); }
    renderTimeline();
  };
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); done(true); }
    else if (e.key === 'Escape') { e.preventDefault(); done(false); }
  });
  inp.addEventListener('blur', () => done(true));
}

function iconBtn(fn) {
  const b = h('button.mini', { type: 'button' }, icon('eye'));
  b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
  return b;
}
function setMini(b, ic, title, state) {
  b.title = title;
  b.className = 'mini' + (state ? ' ' + state : '');
  const use = b.querySelector('use');
  if (use) use.setAttribute('href', '#' + ic);
}

/* ----------------------- extensão dos grupos ----------------------- */
const hasAudioDeep = (c) => c.type === 'audio' || (c.sub?.clips || []).some(hasAudioDeep);

/** Desenha, na camada do grupo, até onde vão o vídeo e o áudio das filhas. */
export function refreshGroupSpans() {
  for (const [id, { lane, track }] of laneEls) {
    if (track.type !== 'group') continue;
    const box = lane.querySelector('.group-span');
    if (!box) continue;
    box.innerHTML = '';
    const kids = new Set();
    const walk = (gid) => {
      for (const t of scopeTracks()) {
        if (t.groupId !== gid) continue;
        kids.add(t.id);
        if (t.type === 'group') walk(t.id);
      }
    };
    walk(id);
    const list = scopeClips().filter((c) => kids.has(c.trackId));
    if (!list.length) continue;
    const range = (arr) => (arr.length
      ? { a: Math.max(0, Math.min(...arr.map((c) => c.start))), b: Math.max(...arr.map((c) => c.start + c.dur)) }
      : null);
    const put = (cls, sp) => {
      if (!sp) return;
      const el = h('div.' + cls);
      el.style.left = sp.a * S.pps + 'px';
      el.style.width = Math.max(4, (sp.b - sp.a) * S.pps) + 'px';
      box.append(el);
    };
    put('gspan-v', range(list.filter((c) => c.type !== 'audio' && c.type !== 'filter')));
    put('gspan-a', range(list.filter(hasAudioDeep)));
  }
}

function buildClips() {
  const p = S.project;
  const seen = new Set();
  for (const track of scopeTracks()) {
    const lane = laneEls.get(track.id)?.lane;
    if (!lane) continue;
    for (const clip of clipsOf(track.id)) {
      seen.add(clip.id);
      let el = clipEls.get(clip.id);
      if (!el) {
        el = makeClipEl(clip, track);
        clipEls.set(clip.id, el);
        lane.append(el);
      } else if (el.parentElement !== lane) lane.append(el);
      layoutClip(el, clip);
      el.classList.toggle('sel', S.sel.includes(clip.id));
    }
  }
  for (const [id, el] of clipEls) {
    if (!seen.has(id)) { el.remove(); clipEls.delete(id); }
  }
}

/* ------------------------------ crossfade ------------------------------ */
/** Desenha a área de overlap entre clipes vizinhos com o gráfico das 2 curvas. */
function buildCrossfades() {
  if (!lanesEl) return;
  for (const el of lanesEl.querySelectorAll('.xfade')) el.remove();
  for (const [tid, { lane }] of laneEls) {
    const list = clipsOf(tid).filter((c) => c.type !== 'filter');
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1], b = list[i];
      const o0 = Math.max(0, b.start);
      const o1 = Math.min(a.start + a.dur, b.start + b.dur);
      if (o1 - o0 < 0.02) continue;
      const box = h('div.xfade', { title: 'Crossfade automático · botão direito para opções' });
      box.style.left = o0 * S.pps + 'px';
      box.style.width = Math.max(6, (o1 - o0) * S.pps) + 'px';
      const cv = h('canvas');
      box.append(cv);
      box.addEventListener('pointerdown', (e) => e.stopPropagation());
      box.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openXfadeMenu(e, b);
      });
      lane.append(box);
      drawXfade(cv, b.xfade || 'smooth');
    }
  }
}

function drawXfade(cv, curve) {
  const w = Math.max(8, Math.round(cv.parentElement?.clientWidth || 60));
  const hgt = 14;
  cv.width = w;
  cv.height = hgt;
  const c = cv.getContext('2d');
  c.clearRect(0, 0, w, hgt);
  const y = (v) => hgt - 2 - v * (hgt - 4);
  const line = (fn, color) => {
    c.strokeStyle = color;
    c.lineWidth = 1;
    c.beginPath();
    for (let x = 0; x <= w; x++) {
      const Y = y(fn(x / w));
      if (x === 0) c.moveTo(x + 0.5, Y); else c.lineTo(x + 0.5, Y);
    }
    c.stroke();
  };
  line((p) => xfadeCurve(curve, p), 'rgba(181,242,75,.95)');   // entra
  line((p) => 1 - xfadeCurve(curve, p), 'rgba(255,122,140,.9)'); // sai
}

function openXfadeMenu(e, clip) {
  const cur = clip.xfade || 'smooth';
  openMenu(e.clientX, e.clientY, [
    { label: `Crossfade · ${tc(clip.start)} → ${tc(clip.start + clip.dur)}`, icon: 'transition', disabled: true },
    ...XFADE_CURVES.map((op) => ({
      label: op.label, icon: 'transition', checked: cur === op.value,
      action: () => {
        snapshot();
        clip.xfade = op.value;
        touch('edit');
        emit('restructure');
      },
    })),
  ]);
}

export function syncSelection() {
  for (const [id, el] of clipEls) {
    el.classList.toggle('sel', S.sel.includes(id));
  }
  for (const [id, { head, lane }] of laneEls) {
    const on = S.selTracks.includes(id);
    head.classList.toggle('sel', on);
    head.classList.toggle('cur', !on && S.selTrack === id);
    head.classList.toggle('multi', S.selTracks.length > 1 && on);
    lane.classList.toggle('lane-sel', on && S.selTracks.length > 1);
  }
}

function layoutClip(el, clip) {
  const w = Math.max(6, clip.dur * S.pps);
  el.style.left = clip.start * S.pps + 'px';
  el.style.width = w + 'px';
  const nameEl = el.querySelector('.clip-name');
  if (nameEl) nameEl.textContent = clip.name || clip.type;
  layoutWave(el, clip, w);
  layoutFilmstrip(el, clip, w);
}

/** Atualiza só as ondas, sem reconstruir a timeline inteira. */
export function refreshWaveforms() {
  for (const [id, el] of clipEls) {
    const clip = clipById(id);
    if (clip) layoutWave(el, clip, Math.max(6, clip.dur * S.pps));
  }
}

let waveScrollRaf = 0;
function scheduleWaveScroll() {
  if (waveScrollRaf) return;
  waveScrollRaf = requestAnimationFrame(() => { waveScrollRaf = 0; refreshWaveforms(); });
}

/** Alinha a waveform ao trecho visível (trim + velocidade) do clipe. */
function layoutWave(el, clip, w) {
  const wave = el.querySelector('.clip-wave');
  if (!wave) return;
  const asset = assets.get(clip.assetId);
  const cv = wave.querySelector('canvas');
  if (!cv) return;
  if (!asset?.peaks?.length) {
    // mídia antiga ainda sem picos: usa a imagem até a regeneração terminar
    if (asset?.wave) wave.style.backgroundImage = `url(${asset.wave})`;
    cv.style.display = 'none';
    return;
  }
  cv.style.display = '';
  wave.style.backgroundImage = '';
  if (clip.type === 'video') wave.classList.add('has-wave');
  const H = Math.max(8, Math.round(wave.clientHeight || el.clientHeight || 40));
  // desenha só a janela visível do clipe: barras de 1px reais em qualquer zoom
  const viewL = bodyEl?.scrollLeft || 0;
  const viewW = bodyEl?.clientWidth || 1200;
  const elLeft = el.offsetLeft || 0;
  const vx0 = Math.max(0, Math.floor(viewL - elLeft - 24));
  const vx1 = Math.min(w, Math.ceil(viewL + viewW - elLeft + 24));
  if (vx1 - vx0 < 1) {
    cv.style.width = '1px';
    cv.width = 1;
    cv.height = 1;
    return;
  }
  const W = Math.round(vx1 - vx0);
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  cv.style.left = Math.round(vx0) + 'px';
  cv.style.width = W + 'px';
  cv.style.height = '100%';
  const rev = [asset.waveRev || 0, Math.round(vx0), W, H, (clip.trimIn || 0).toFixed(3), clip.dur.toFixed(3), clip.speed || 1, clip.reverse ? 1 : 0,
    clip.audio?.volume ?? 1, clip.audio?.fadeIn || 0, clip.audio?.fadeOut || 0, clip.anim?.fadeIn || 0, clip.anim?.fadeOut || 0, clip.audio?.muted ? 1 : 0].join(':');
  if (cv.dataset.rev === rev) return;
  cv.dataset.rev = rev;
  const c = cv.getContext('2d');
  c.clearRect(0, 0, W, H);
  drawWaveBars(c, clip, asset, W, H, vx0, Math.max(1, w));
}

/** Barras verticais de 1px com 1px de espaço, metade positiva apoiada no fundo. */
function drawWaveBars(c, clip, asset, W, H, x0, clipW) {
  const peaks = asset.peaks;
  const n = peaks.length;
  const dur = asset.duration || clip.dur || 1;
  const speed = clip.speed || 1;
  const span = clip.dur * speed;
  const track = trackById(clip.trackId);
  const tv = track ? trackVolume(track) : 1;
  const muted = clip.audio?.muted || (track ? trackMuted(track) : false);
  const hMax = Math.max(2, H - 1);
  const sibs = clipsOf(clip.trackId);
  for (let px = 0; px < W; px += 2) {
    const f0 = (x0 + px) / clipW, f1 = Math.min(1, (x0 + px + 2) / clipW);
    const s0 = clip.trimIn + (clip.reverse ? 1 - f0 : f0) * span;
    const s1 = clip.trimIn + (clip.reverse ? 1 - f1 : f1) * span;
    const a = (Math.min(s0, s1) / dur) * n;
    const b = (Math.max(s0, s1) / dur) * n;
    let peak = 0;
    const i0 = Math.max(0, Math.floor(a)), i1 = Math.min(n, Math.max(i0 + 1, Math.ceil(b)));
    for (let i = i0; i < i1; i++) if (peaks[i] > peak) peak = peaks[i];
    if (!peak) continue;
    const local = ((f0 + f1) / 2) * clip.dur;
    let gain = muted ? 0 : volumeAt(clip, local) * tv;
    gain *= crossfadeMul(clip, clip.start + local, sibs);
    if (clip.audio?.fadeIn > 0) gain *= clamp(local / clip.audio.fadeIn, 0, 1);
    if (clip.audio?.fadeOut > 0) gain *= clamp((clip.dur - local) / clip.audio.fadeOut, 0, 1);
    if (clip.anim?.fadeIn > 0) gain *= clamp(local / clip.anim.fadeIn, 0, 1);
    if (clip.anim?.fadeOut > 0) gain *= clamp((clip.dur - local) / clip.anim.fadeOut, 0, 1);
    const level = (peak / 255) * gain;
    if (level <= 0.004) continue;
    const lvl = Math.min(1, level);
    const hMain = Math.min(lvl, 0.95) * hMax;
    const hTip = Math.max(0, lvl - 0.95) * hMax;
    c.fillStyle = 'rgba(181,242,75,.72)';
    c.fillRect(px, H - hMain, 1, hMain);
    if (hTip > 0) {
      c.fillStyle = level > 1 ? '#7a1026' : '#ff4d4d';
      c.fillRect(px, H - hMain - hTip, 1, hTip);
    }
  }
}

/* ------------------------------ filmstrip ------------------------------ */
/** Desenha frames reais do vídeo nas partes visíveis do clipe. */
function layoutFilmstrip(el, clip, w) {
  const box = el.querySelector('.clip-frames');
  if (!box) return;
  const asset = assets.get(clip.assetId);
  if (!asset || asset.kind !== 'video' || !asset.url) {
    if (box.firstChild) box.textContent = '';
    el._film = null;
    return;
  }
  const left = clip.start * S.pps;
  const viewL = bodyEl.scrollLeft - 240;
  const viewR = bodyEl.scrollLeft + (bodyEl.clientWidth || 800) + 240;
  if (left + w < viewL || left > viewR) {
    if (box.firstChild) box.textContent = '';
    el._film = null;
    return;
  }
  const total = Math.max(1, Math.round(w / FRAME_W));
  const slotW = w / total;
  const i0 = Math.max(0, Math.floor(Math.max(0, viewL - left) / slotW));
  const i1 = Math.min(total - 1, Math.ceil(Math.min(w, viewR - left) / slotW));
  let film = el._film;
  if (!film) film = el._film = { map: new Map(), key: '' };
  const key = `${i0}:${i1}:${total}:${clip.trimIn}:${clip.speed || 1}:${clip.reverse ? 1 : 0}:${clip.dur}`;
  if (film.key !== key) {
    for (const [i, node] of film.map) {
      if (i < i0 || i > i1) { node.remove(); film.map.delete(i); }
    }
    for (let i = i0; i <= i1; i++) {
      let node = film.map.get(i);
      if (!node) { node = h('div.clip-frame'); film.map.set(i, node); box.append(node); }
      node.style.left = i * slotW + 'px';
      node.style.width = slotW + 'px';
    }
    film.key = key;
  }
  const full = asset.duration || clip.dur || 1;
  const sp = clip.speed || 1;
  // de trás para frente: a fila de extração é LIFO, então o frame mais à
  // esquerda (primeiro que o olho procura) é extraído antes
  for (let i = i1; i >= i0; i--) {
    const node = film.map.get(i);
    if (!node) continue;
    const local = ((i + 0.5) / total) * clip.dur;
    const src = clip.trimIn + (clip.reverse ? (clip.dur - local) : local) * sp;
    const t = clamp(src, 0, Math.max(0, full - 0.001));
    const url = frameURL(asset, t);
    if (url) {
      if (node.dataset.url !== url) {
        node.style.backgroundImage = `url(${url})`;
        node.dataset.url = url;
      }
    } else if (!node.dataset.url && asset.thumb && node.dataset.fb !== '1') {
      node.style.backgroundImage = `url(${asset.thumb})`;
      node.dataset.fb = '1';
    }
  }
}

let filmRaf = 0;

/** Agenda a atualização dos filmstrips (scroll, zoom, frames prontos). */
export function scheduleFilmRefresh() {
  if (filmRaf) return;
  filmRaf = requestAnimationFrame(() => {
    filmRaf = 0;
    if (!bodyEl) return;
    for (const [id, el] of clipEls) {
      const clip = clipById(id);
      if (!clip || clip.type !== 'video') continue;
      layoutFilmstrip(el, clip, Math.max(6, clip.dur * S.pps));
    }
  });
}

/* ----------------------------- menus de contexto ----------------------------- */
function openClipMenu(e, clip) {
  const multi = S.sel.length > 1;
  const items = [
    { label: 'Cortar no playhead', icon: 'cut', shortcut: 'B', action: () => splitAtPlayhead() },
    { label: 'Duplicar', icon: 'dup', shortcut: 'Ctrl+D', action: () => duplicateSelection() },
    {
      label: 'Copiar', icon: 'copy', shortcut: 'Ctrl+C',
      action: () => { const n = copySelection(); if (n) toast(`${n} clipe${n === 1 ? '' : 's'} copiado${n === 1 ? '' : 's'}`); },
    },
    {
      label: 'Colar no playhead', icon: 'paste', shortcut: 'Ctrl+V', disabled: !hasClipboard(),
      action: () => pasteClipboard(S.time),
    },
    { separator: true },
  ];
  if (clip.type === 'video' && clip.assetId && !clip.linkedId) {
    items.push({ label: 'Separar áudio', icon: 'audio', action: () => splitAudioClip(clip) });
  }
  if (clip.type !== 'filter' && clip.type !== 'compound') {
    items.push({
      label: clip.reverse ? 'Desativar reverse' : 'Reverter clipe', icon: 'loop',
      action: () => {
        snapshot();
        const v = !clip.reverse;
        for (const c of S.sel.map(clipById).filter(Boolean)) c.reverse = v;
        touch('edit');
      },
    });
  }
  if (isCompound(clip)) {
    items.push({
      label: 'Abrir composto', icon: 'layers',
      action: () => enterCompound(clip.id),
    });
    items.push({
      label: 'Desfazer composto', icon: 'layers',
      action: () => {
        const n = decomposeCompound(clip);
        if (n) toast(`${n} clipe${n === 1 ? '' : 's'} restaurado${n === 1 ? '' : 's'}`);
      },
    });
  } else if (S.sel.length >= 2) {
    items.push({
      label: 'Criar clipe composto', icon: 'layers',
      action: () => {
        const r = makeCompound(S.sel);
        if (!r) { toast('Selecione ao menos 2 clipes visuais'); return; }
        toast(r.skipped ? 'Composto criado (áudio/filtros ficaram fora)' : 'Clipe composto criado');
      },
    });
  }
  items.push({ separator: true });
  items.push({
    label: multi ? `Excluir ${S.sel.length} clipes` : 'Excluir clipe',
    icon: 'trash', shortcut: 'Del', danger: true,
    action: () => deleteAnySelection(),
  });
  openMenu(e.clientX, e.clientY, items);
}

function openTrackMenu(e, track) {
  const tracks = S.selTracks.includes(track.id)
    ? S.selTracks.map(trackById).filter(Boolean)
    : [track];
  const ids = tracks.map((t) => t.id);
  const allHidden = tracks.every((t) => t.hidden);
  const allMuted = tracks.every((t) => t.muted);
  const allLocked = tracks.every((t) => t.locked);
  const anyGroup = tracks.some((t) => t.type === 'group' || t.groupId);
  const childSet = new Set(ids);
  for (const t of tracks) if (t.type === 'group') for (const c of childrenOf(t.id)) childSet.add(c.id);
  const clipIds = scopeClips().filter((c) => childSet.has(c.trackId)).map((c) => c.id);
  const toggle = (prop, ic, onLabel, offLabel) => ({
    label: (prop === 'hidden' ? allHidden : prop === 'muted' ? allMuted : allLocked) ? onLabel : offLabel,
    icon: ic,
    action: () => { toggleTrackProp(ids, prop); touch('track'); renderTimeline(); },
  });
  openMenu(e.clientX, e.clientY, [
    { label: tracks.length > 1 ? `Renomear "${track.name}"` : 'Renomear camada', icon: 'text', action: () => renameTrack(track) },
    {
      label: 'Duplicar camada', icon: 'dup', disabled: tracks.length > 1 || track.type === 'group',
      action: () => {
        snapshot();
        const c = duplicateTrack(track.id);
        if (c) { selectTracks([c.id], c.id); toast('Camada duplicada'); }
      },
    },
    { separator: true },
    toggle('hidden', 'eye', 'Mostrar camada', 'Ocultar camada'),
    toggle('muted', 'vol', 'Ativar som', 'Silenciar camada'),
    toggle('locked', 'lock', 'Desbloquear camada', 'Bloquear camada'),
    { separator: true },
    {
      label: 'Agrupar selecionadas', icon: 'layers', disabled: !tracks.some((t) => t.type === 'layer'),
      action: () => {
        snapshot();
        const g = groupTracks(ids);
        if (g) { selectTracks([g.id], g.id); touch('track'); renderTimeline(); toast('Grupo criado'); }
        else S.history.pop();
      },
    },
    {
      label: 'Desagrupar', icon: 'ungroup', disabled: !anyGroup,
      action: () => {
        snapshot();
        if (ungroupTracks(ids)) { touch('track'); renderTimeline(); toast('Grupo desfeito'); }
        else S.history.pop();
      },
    },
    { separator: true },
    {
      label: 'Selecionar clipes da camada', icon: 'layers', disabled: !clipIds.length,
      action: () => select(clipIds),
    },
    {
      label: 'Mover para cima', icon: 'up', disabled: ids.length !== 1,
      action: () => { snapshot(); if (moveTrackOrder(track.id, -1)) touch('track'); else S.history.pop(); },
    },
    {
      label: 'Mover para baixo', icon: 'down', disabled: ids.length !== 1,
      action: () => { snapshot(); if (moveTrackOrder(track.id, 1)) touch('track'); else S.history.pop(); },
    },
    { separator: true },
    {
      label: track.type === 'group' ? 'Excluir grupo e conteúdo' : (tracks.length > 1 ? `Excluir ${tracks.length} camadas` : 'Excluir camada'),
      icon: 'trash', shortcut: 'Del', danger: true,
      action: () => {
        snapshot();
        const n = deleteTracks(ids);
        if (n) toast(track.type === 'group' ? 'Grupo excluído' : 'Camada excluída');
      },
    },
  ]);
}

function onLaneMenu(e) {
  if (e.target.closest('.clip')) return;
  e.preventDefault();
  const track = trackAtY(yToContent(e.clientY));
  if (track) { S.selTrack = track.id; emit('selection'); }
  openMenu(e.clientX, e.clientY, [
    { label: 'Adicionar camada', icon: 'plus', action: () => { addLayerTrack('layer'); toast('Nova camada'); } },
    { label: 'Adicionar camada de filtro', icon: 'filter', action: () => { addLayerTrack('filter'); toast('Camada de filtro criada'); } },
    { label: 'Adicionar texto no playhead', icon: 'text', action: () => addTextClip('title') },
    { separator: true },
    { label: 'Colar no playhead', icon: 'paste', shortcut: 'Ctrl+V', disabled: !hasClipboard(), action: () => pasteClipboard(S.time) },
    { label: 'Selecionar tudo', icon: 'layers', shortcut: 'Ctrl+A', action: () => selectAllClips() },
    { separator: true },
    { label: 'Ajustar zoom', icon: 'fit', action: () => setZoomFit() },
  ]);
}

const TYPE_ICON = { video: 'video', image: 'image', audio: 'audio', text: 'text', filter: 'filter', compound: 'layers' };

function makeClipEl(clip, track) {
  const el = h('div.clip', { dataset: { id: clip.id, type: clip.type } });
  el.dataset.type = clip.type;
  el.append(h('div.clip-fill'));
  if (clip.type === 'video') el.append(h('div.clip-frames'));
  if (clip.type === 'audio' || clip.type === 'video') el.append(h('div.clip-wave', h('canvas.wave-cv')));
  el.append(h('div.clip-label',
    icon(TYPE_ICON[clip.type] || 'video', 'ic sm'),
    h('span.clip-name', clip.name || clip.type),
    clip.type === 'compound' ? h('span.clip-badge', String(clip.sub?.clips?.length || 0)) : null));
  el.append(h('div.h.l'), h('div.h.r'));
  el.addEventListener('pointerdown', onClipDown);
  el.addEventListener('dblclick', (e) => {
    if (!isCompound(clip)) return;
    e.preventDefault();
    e.stopPropagation();
    enterCompound(clip.id);
  });
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    const c = clipById(el.dataset.id);
    if (!c) return;
    if (!S.sel.includes(c.id)) select([c.id], c.trackId);
    openClipMenu(e, c);
  });
  fillClipMedia(el, clip);
  return el;
}

function fillClipMedia(el, clip) {
  const asset = assets.get(clip.assetId);
  if (!asset) return;
  const fill = el.querySelector('.clip-fill');
  if (asset.kind === 'image') {
    if (asset.thumb) fill.style.backgroundImage = `url(${asset.thumb})`;
    else if (asset.url) fill.style.backgroundImage = `url(${asset.url})`;
  } else {
    if (asset.thumb) fill.style.backgroundImage = `url(${asset.thumb})`;
    else { el.dataset.asset = asset.id; thumbQueue.add(asset.id); queueThumbs(); }
  }
}

let thumbRunning = false;
async function queueThumbs() {
  if (thumbRunning) return;
  thumbRunning = true;
  while (thumbQueue.size) {
    const id = [...thumbQueue][0];
    thumbQueue.delete(id);
    const asset = assets.get(id);
    if (!asset) continue;
    if (!asset.thumb) {
      try { asset.thumb = await thumbOf(asset); } catch { }
    }
    if (asset.thumb) {
      for (const [clipId, el] of clipEls) {
        const c = clipById(clipId);
        if (c?.assetId === id) el.querySelector('.clip-fill').style.backgroundImage = `url(${asset.thumb})`;
      }
    }
  }
  thumbRunning = false;
}

/* -------------------------------- ruler -------------------------------- */
function drawRuler() {
  if (!rulerCtx) return;
  const dpr = devicePixelRatio;
  // régua virtualizada: o canvas cobre só a janela visível (sem limite de 65k px)
  const viewL = Math.max(0, Math.round(bodyEl?.scrollLeft || 0));
  const viewW = Math.max(200, Math.round(bodyEl?.clientWidth || 800));
  const w = viewW;
  const hgt = RULER_H;
  const bw = Math.floor(w * dpr), bh = Math.floor(hgt * dpr);
  if (rulerEl.width !== bw || rulerEl.height !== bh) { rulerEl.width = bw; rulerEl.height = bh; }
  rulerEl.style.width = w + 'px';
  rulerEl.style.height = hgt + 'px';
  rulerEl.style.left = viewL + 'px';
  const c = rulerCtx;
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, hgt);
  c.fillStyle = '#0c0e11';
  c.fillRect(0, 0, w, hgt);
  c.font = '10px Inter, system-ui, sans-serif';
  c.textBaseline = 'middle';

  const fps = S.project?.fps || 30;
  const fw = S.pps / fps;

  if (fw >= 6) {
    // grade de frames: faixas alternadas + régua por frame
    const f0 = Math.floor(viewL / fw);
    const f1 = Math.ceil((viewL + viewW) / fw);
    for (let f = f0; f < f1; f++) {
      if (f % 2) continue;
      c.fillStyle = 'rgba(255,255,255,.028)';
      c.fillRect(Math.round(f * fw - viewL), 0, Math.ceil(fw), hgt);
    }
    const k = Math.max(1, Math.ceil(64 / fw));
    for (let f = f0; f <= f1; f++) {
      const x = Math.round(f * fw - viewL) + 0.5;
      if (x < 0 || x > w) continue;
      const major = f % k === 0;
      c.fillStyle = major ? '#2c323a' : '#1b2027';
      c.fillRect(x, hgt - (major ? 8 : 4), 1, major ? 8 : 4);
      if (major) {
        c.fillStyle = '#7d8794';
        const t = f / fps;
        const m = Math.floor(t / 60), ss = Math.floor(t % 60), ff = f % fps;
        c.fillText(`${m}:${String(ss).padStart(2, '0')}.${String(ff).padStart(2, '0')}`, x + 4, 8);
      }
    }
    return;
  }

  let step = 1;
  const targets = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800, 3600, 7200, 14400, 28800, 86400];
  for (const s of targets) { if (s * S.pps >= 64) { step = s; break; } step = s; }
  const start = Math.floor((viewL / S.pps) / step) * step;
  const end = (viewL + viewW) / S.pps;
  for (let t = start; t <= end; t += step) {
    const x = Math.round(t * S.pps - viewL) + 0.5;
    c.fillStyle = '#2c323a';
    c.fillRect(x, hgt - 8, 1, 8);
    c.fillStyle = '#7d8794';
    c.fillText(fmtRuler(t, step), x + 4, 8);
    // subdivisões
    const sub = step / (step >= 1 ? 4 : 2);
    for (let k = 1; k < (step >= 1 ? 4 : 2); k++) {
      const xx = Math.round((t + sub * k) * S.pps - viewL) + 0.5;
      c.fillStyle = '#20252c';
      c.fillRect(xx, hgt - 4, 1, 4);
    }
  }
}

function fmtRuler(t, step) {
  if (step < 1) {
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return `${m}:${String(s).padStart(2, '0')}.${Math.round((t % 1) * 10)}`;
  }
  if (t >= 3600) return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(Math.round(t % 60)).padStart(2, '0')}`;
  const m = Math.floor(t / 60), s = Math.round(t % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/* ------------------------------ playhead ------------------------------ */
export function updatePlayhead() {
  if (!playheadEl) return;
  playheadEl.style.left = S.time * S.pps + 'px';
  document.getElementById('tlTime').textContent = tc(S.time, S.project?.fps || 30);
  document.getElementById('timecode').textContent = tc(S.time, S.project?.fps || 30);
  document.getElementById('durationLabel').textContent = '/ ' + tc(projectDuration(), S.project?.fps || 30);
  updateKeyRowValues();
}

const timeFromClientX = (clientX) => {
  const r = bodyEl.getBoundingClientRect();
  return Math.max(0, (clientX - r.left + bodyEl.scrollLeft) / S.pps);
};

/* ------------------------------ frames ------------------------------ */
const fpsNow = () => S.project?.fps || 30;
const frameW = () => S.pps / fpsNow();
const snapFrame = (t) => Math.round(t * fpsNow()) / fpsNow();
/** Preserva a precisão exata do frame (evita drift do arredondamento em ms). */
const fine = (v) => Math.round(v * 1e6) / 1e6;
/** O playhead fecha no frame quando o zoom mostra os frames. */
const snapPlayhead = (t) => (frameW() >= 4 ? snapFrame(t) : t);
/** Vídeo e imagem sempre começam/terminam em frames inteiros. */
const clipFrameSnap = (clip) => clip?.type === 'video' || clip?.type === 'image';

const yToContent = (clientY) => {
  const r = canvasEl.getBoundingClientRect();
  return clientY - r.top;
};

function trackAtY(y) {
  let top = RULER_H;
  const kf = kfRowsInfo();
  for (const track of scopeTracks()) {
    if (groupOf(track)?.collapsed) continue;
    const hgt = laneHeight(track);
    if (y >= top && y < top + hgt) return track;
    top += hgt;
    if (kf && track.id === kf.trackId) top += kf.height;
  }
  return null;
}

/* ------------------------------- eventos ------------------------------- */
function onRulerDown(e) {
  e.preventDefault();
  const move = (ev) => {
    const raw = timeFromClientX(ev.clientX);
    const sn = snapTime(raw, null, true);
    if (sn !== raw) showSnapLine(sn); else hideSnapLine();
    // o snap magnético tem prioridade sobre o snap de frame
    seek(sn !== raw ? sn : snapPlayhead(raw));
  };
  move(e);
  const up = () => {
    hideSnapLine();
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
}

let drag = null;

function onDown(e) {
  if (e.button === 2) return;
  if (e.target.closest('.kfh-section,.kfh,.kfl-section,.kfl,.kfd')) return;
  const t = timeFromClientX(e.clientX);
  const clipEl = e.target.closest('.clip');
  const track = trackAtY(yToContent(e.clientY));

  if (!clipEl) {
    // arrastar na área vazia = seleção por retângulo; clique simples = seek
    const base = (e.shiftKey || e.ctrlKey || e.metaKey) ? [...S.sel] : [];
    const x0 = e.clientX, y0 = e.clientY;
    let moved = false, box = null;
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientX - x0) < 4 && Math.abs(ev.clientY - y0) < 4) return;
      moved = true;
      const r = lanesEl.getBoundingClientRect();
      const xa = Math.min(x0, ev.clientX), xb = Math.max(x0, ev.clientX);
      const ya = Math.min(y0, ev.clientY), yb = Math.max(y0, ev.clientY);
      if (!box) {
        box = h('div.marquee');
        lanesEl.append(box);
      }
      box.style.left = (xa - r.left) + 'px';
      box.style.top = (ya - r.top) + 'px';
      box.style.width = (xb - xa) + 'px';
      box.style.height = (yb - ya) + 'px';
      const hits = [];
      for (const [id, el] of clipEls) {
        const c = el.getBoundingClientRect();
        if (c.right >= xa && c.left <= xb && c.bottom >= ya && c.top <= yb) hits.push(id);
      }
      const next = [...new Set([...base, ...hits])];
      S.sel = next;
      S.selTracks = [];
      if (next.length) S.selTrack = clipById(next[0])?.trackId || S.selTrack;
      for (const [id, el] of clipEls) el.classList.toggle('sel', next.includes(id));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (box) box.remove();
      if (moved) {
        emit('selection');
      } else {
        clearSelection();
        if (track) S.selTrack = track.id;
        emit('selection');
        seek(clamp(snapPlayhead(t), 0, projectDuration()));
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return;
  }
  e.preventDefault();
}

function onClipDown(e) {
  if (e.button === 2) return;
  e.preventDefault();
  e.stopPropagation();
  const el = e.currentTarget;
  const clip = clipById(el.dataset.id);
  if (!clip) return;
  const track = trackById(clip.trackId);
  if (trackLocked(track)) return;

  if (e.shiftKey) {
    if (S.sel.includes(clip.id)) S.sel = S.sel.filter((id) => id !== clip.id);
    else S.sel.push(clip.id);
    S.selTrack = clip.trackId;
    emit('selection');
    syncSelection();
  } else if (!S.sel.includes(clip.id)) {
    select([clip.id], clip.trackId);
    syncSelection();
  } else {
    S.selTrack = clip.trackId;
    emit('selection');
  }

  const handle = e.target.classList.contains('h') ? (e.target.classList.contains('l') ? 'trimL' : 'trimR') : 'move';
  const group = handle === 'move' && S.sel.length > 1 && S.sel.includes(clip.id)
    ? S.sel.map(clipById).filter((c) => c && c.id !== clip.id).map((c) => ({ c, start0: c.start }))
    : null;
  snapshot();
  drag = {
    mode: handle, clip,
    x0: e.clientX, start0: clip.start, dur0: clip.dur, trim0: clip.trimIn,
    keys0: clip.keys ? JSON.parse(JSON.stringify(clip.keys)) : null,
    sub0: clip.sub ? JSON.parse(JSON.stringify(clip.sub.clips)) : null,
    group,
    scroll0: bodyEl.scrollLeft,
    lastX: e.clientX, lastY: e.clientY, autoRaf: 0,
    trackId: clip.trackId, changed: false,
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  drag.autoRaf = requestAnimationFrame(autoScroll);
}

/** Rola a timeline quando o ponteiro chega perto da borda durante um arrasto. */
function autoScroll() {
  if (!drag) return;
  const r = bodyEl.getBoundingClientRect();
  const edge = 56;
  let d = 0;
  if (drag.lastX > r.right - edge) d = Math.ceil(((drag.lastX - (r.right - edge)) / edge) * 24);
  else if (drag.lastX < r.left + edge) d = -Math.ceil((((r.left + edge) - drag.lastX) / edge) * 24);
  if (d) {
    const before = bodyEl.scrollLeft;
    bodyEl.scrollLeft = Math.max(0, before + d);
    if (bodyEl.scrollLeft !== before) onMove({ clientX: drag.lastX, clientY: drag.lastY });
  }
  drag.autoRaf = requestAnimationFrame(autoScroll);
}

const snapPoints = (excludeId, skipTime = false) => {
  const pts = [0];
  if (!skipTime) pts.push(S.time);
  for (const c of scopeClips()) {
    if (c.id === excludeId) continue;
    pts.push(c.start, c.start + c.dur);
  }
  return pts;
};

function snapTime(t, excludeId, skipTime = false) {
  if (!S.snap) return t;
  const thresh = 9 / S.pps;
  let best = t, bd = thresh;
  for (const p of snapPoints(excludeId, skipTime)) {
    const d = Math.abs(p - t);
    if (d < bd) { bd = d; best = p; }
  }
  return best;
}

const showSnapLine = (t) => {
  if (!snapEl) return;
  snapEl.style.left = t * S.pps + 'px';
  snapEl.style.display = 'block';
};
const hideSnapLine = () => { if (snapEl) snapEl.style.display = 'none'; };

function onMove(e) {
  if (!drag) return;
  const { clip } = drag;
  drag.lastX = e.clientX;
  drag.lastY = e.clientY;
  // o scroll automático conta como deslocamento do conteúdo
  const dt = (e.clientX - drag.x0 + (bodyEl.scrollLeft - drag.scroll0)) / S.pps;
  if (Math.abs(e.clientX - drag.x0) > 2) drag.changed = true;

  if (drag.mode === 'move') {
    let ns = Math.max(0, drag.start0 + dt);
    const sStart = snapTime(ns, clip.id);
    const sEnd = snapTime(ns + clip.dur, clip.id);
    const dStart = Math.abs(sStart - ns) > 1e-4 ? sStart - ns : null;
    const dEnd = Math.abs(sEnd - (ns + clip.dur)) > 1e-4 ? sEnd - (ns + clip.dur) : null;
    let delta = 0, snapAt = null;
    if (dStart != null && (dEnd == null || Math.abs(dStart) <= Math.abs(dEnd))) { delta = dStart; snapAt = sStart; }
    else if (dEnd != null) { delta = dEnd; snapAt = sEnd; }
    ns = Math.max(0, ns + delta);
    if (snapAt != null) showSnapLine(snapAt); else hideSnapLine();
    if (clipFrameSnap(clip)) ns = snapFrame(ns);
    clip.start = clipFrameSnap(clip) ? fine(ns) : Math.round(ns * 1000) / 1000;
    // move junto os demais selecionados
    if (drag.group) {
      const shift = clip.start - drag.start0;
      for (const g of drag.group) {
        if (g.c === clip) continue;
        g.c.start = Math.max(0, Math.round((g.start0 + shift) * 1000) / 1000);
        const gel = clipEls.get(g.c.id);
        if (gel) layoutClip(gel, g.c);
      }
    }
    // o conteúdo do composto anda junto com o clipe
    if (drag.sub0) {
      clip.sub.clips = JSON.parse(JSON.stringify(drag.sub0));
      shiftCompoundContent(clip, clip.start - drag.start0);
    }
    // troca de camada
    const trk = trackAtY(yToContent(e.clientY));
    if (trk && trk.id !== clip.trackId && !trackLocked(trk) && trk.type === 'layer') {
      const nel = laneEls.get(trk.id)?.lane;
      const el2 = clipEls.get(clip.id);
      if (nel && el2) { nel.append(el2); clip.trackId = trk.id; }
    }
  } else if (drag.mode === 'trimL') {
    const maxStart = drag.start0 + drag.dur0 - 0.1;
    const media = clip.type === 'video' || clip.type === 'audio';
    const minStart = media ? drag.start0 - drag.trim0 / (clip.speed || 1) : 0;
    let ns = clamp(snapTime(drag.start0 + dt, clip.id), Math.max(0, minStart), maxStart);
    if (S.snap && Math.abs(ns - (drag.start0 + dt)) > 1e-4) showSnapLine(ns); else hideSnapLine();
    if (clipFrameSnap(clip)) ns = clamp(snapFrame(ns), Math.max(0, minStart), maxStart);
    const delta = ns - drag.start0;
    clip.start = clipFrameSnap(clip) ? fine(ns) : Math.round(ns * 1000) / 1000;
    clip.dur = clipFrameSnap(clip) ? fine(drag.dur0 - delta) : Math.round((drag.dur0 - delta) * 1000) / 1000;
    if (media) clip.trimIn = Math.max(0, drag.trim0 + delta * (clip.speed || 1));
    // os keyframes acompanham o corte (o tempo local diminui ao aparar a esquerda)
    if (drag.keys0) {
      clip.keys = JSON.parse(JSON.stringify(drag.keys0));
      shiftKeys(clip, -delta);
    }
  } else if (drag.mode === 'trimR') {
    let nd = drag.dur0 + dt;
    const maxD = clip.type === 'video' || clip.type === 'audio' ? maxDurFor(clip) : 1e9;
    const end = snapTime(clip.start + nd, clip.id);
    if (S.snap && Math.abs(end - (clip.start + nd)) > 1e-4) showSnapLine(end); else hideSnapLine();
    nd = clamp(end - clip.start, 0.1, Math.min(maxD, 1e9));
    if (clipFrameSnap(clip)) nd = Math.max(0.1, snapFrame(clip.start + nd) - clip.start);
    clip.dur = clipFrameSnap(clip) ? fine(nd) : Math.round(nd * 1000) / 1000;
  }
  const el = clipEls.get(clip.id);
  if (el) layoutClip(el, clip);
  buildCrossfades();
  emit('project', 'drag');
}

function onUp() {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  if (drag?.autoRaf) cancelAnimationFrame(drag.autoRaf);
  hideSnapLine();
  if (drag?.changed) {
    if (drag.mode === 'move' && drag.clip.trackId !== drag.trackId) emit('restructure');
    touch('edit');
  } else {
    // nada mudou — remove snapshot
    S.history.pop();
  }
  drag = null;
  emit('selection');
}

/* ---------------------------- ações da UI ---------------------------- */
export function addLayerTrack(type = 'layer') {
  snapshot();
  const tr = addTrack({ type, at: 0 });
  if (type === 'filter') tr.name = 'Filtro';
  touch('track');
  renderTimeline();
  return tr;
}

export function splitAtPlayhead() {
  const t = S.time;
  let targets = S.sel.map(clipById).filter((c) => c && t > c.start + 0.02 && t < c.start + c.dur - 0.02);
  if (!targets.length) {
    targets = scopeClips().filter((c) => {
      const tr = trackById(c.trackId);
      return tr && !trackLocked(tr) && t > c.start + 0.02 && t < c.start + c.dur - 0.02;
    });
  }
  if (!targets.length) return false;
  snapshot();
  const newSel = [];
  for (const c of targets) {
    const origEnd = c.start + c.dur;
    const right = JSON.parse(JSON.stringify(c));
    right.id = 'c_' + uid();
    right.start = t;
    right.dur = Math.round((origEnd - t) * 1000) / 1000;
    right.trimIn = Math.round((c.trimIn + (t - c.start) * (c.speed || 1)) * 1000) / 1000;
    right.linkedId = null;
    right.trans = { in: null, out: null };
    // keyframes: os que ficam antes do corte permanecem à esquerda; o resto
    // vai para o clipe da direita com o tempo local rebaseado
    const splitLocal = Math.round((t - c.start) * 1000) / 1000;
    right.keys = {};
    if (c.keys) {
      for (const [prop, arr] of Object.entries(c.keys)) {
        const left = [], rightArr = [];
        for (const k of arr || []) {
          if (k.t < splitLocal - 0.0005) left.push({ ...k });
          else rightArr.push({ ...k, t: Math.round((k.t - splitLocal) * 1000) / 1000 });
        }
        if (left.length) c.keys[prop] = left;
        else delete c.keys[prop];
        if (rightArr.length) right.keys[prop] = rightArr;
      }
    }
    // blocos da transcrição: o texto também é dividido no corte
    const trk = trackById(c.trackId);
    if (c.text && trk?.kind === 'transcript') {
      const words = String(c.text.content || '').trim().split(/\s+/).filter(Boolean);
      if (words.length > 1) {
        const p = splitLocal / Math.max(0.01, origEnd - c.start);
        const cut = clamp(Math.round(words.length * p), 1, words.length - 1);
        right.text.content = words.slice(cut).join(' ');
        c.text.content = words.slice(0, cut).join(' ');
      }
    }
    c.dur = Math.round((t - c.start) * 1000) / 1000;
    c.trans = { ...(c.trans || {}), out: c.trans?.out || null };
    scopeClips().push(right);
    newSel.push(right.id);
  }
  select(newSel);
  touch('split');
  return true;
}

export function trimToPlayhead(side) {
  const t = S.time;
  const list = S.sel.length ? S.sel.map(clipById).filter(Boolean)
    : scopeClips().filter((c) => { const tr = trackById(c.trackId); return tr && !trackLocked(tr) && t > c.start && t < c.start + c.dur; });
  if (!list.length) return false;
  snapshot();
  for (const c of list) {
    if (t <= c.start || t >= c.start + c.dur) continue;
    if (side === 'left') {
      const delta = t - c.start;
      c.trimIn = Math.round((c.trimIn + delta * (c.speed || 1)) * 1000) / 1000;
      c.start = t;
      c.dur = Math.round((c.dur - delta) * 1000) / 1000;
      if (c.keys) shiftKeys(c, -delta);
    } else {
      c.dur = Math.round((t - c.start) * 1000) / 1000;
    }
  }
  touch('trim');
  return true;
}

export function zoomBy(factor, clientX) {
  const r = bodyEl.getBoundingClientRect();
  const ax = clientX != null ? clientX - r.left : r.width / 2;
  const tAt = (bodyEl.scrollLeft + ax) / S.pps;
  // zoom out sem limite prático: horas de vídeo cabem na tela
  S.pps = clamp(S.pps * factor, 0.02, 800);
  updateZoomLabel();
  renderTimeline();
  bodyEl.scrollLeft = Math.max(0, tAt * S.pps - ax);
}

function updateZoomLabel() {
  const pct = (S.pps / 55) * 100;
  document.getElementById('zoomVal').textContent = (pct < 10 ? pct.toFixed(1) : Math.round(pct)) + '%';
}

export function setZoomFit() {
  const dur = projectDuration();
  const r = bodyEl.getBoundingClientRect();
  S.pps = clamp((r.width - 40) / Math.max(1, dur), 0.02, 800);
  updateZoomLabel();
  bodyEl.scrollLeft = 0;
  renderTimeline();
}

export function scrollToTime(t) {
  const x = t * S.pps;
  const r = bodyEl.getBoundingClientRect();
  if (x < bodyEl.scrollLeft + 40 || x > bodyEl.scrollLeft + r.width - 80) {
    bodyEl.scrollLeft = Math.max(0, x - r.width * 0.35);
  }
}

export function disposeClip(id) { disposeElement(id); }
