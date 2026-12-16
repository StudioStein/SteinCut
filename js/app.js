import {
  S, loadLastProject, newProject, setProject, snapshot, undo, redo, canUndo, canRedo,
  touch, projectDuration, contentDuration, select, selectTracks, clearSelection, clipById, trackById,
  deleteAnySelection, copySelection, cutSelection, pasteClipboard, duplicateSelection, selectAllClips,
  groupTracks, ungroupTracks, moveTrackOrder,
  resizeProject, newClip, newTrack, migrate, snapshot as snap, exitCompound, scopeClips,
} from './state.js';
import {
  initTimeline, renderTimeline, syncSelection, updatePlayhead, splitAtPlayhead,
  trimToPlayhead, addLayerTrack, zoomBy, setZoomFit, scrollToTime, refreshWaveforms, scheduleFilmRefresh,
  syncKeyRows, refreshGroupSpans,
} from './timeline.js';
import { initInspector, renderInspector } from './inspector.js';
import { initPanels, renderPanel, addAssetFromFile, addTextClip, addAssetToTimeline, addFilterClip, toast, layerTrack, refreshAssetWave, addCaptionSegments, exportSrt } from './panels.js';
import { restoreAssets, assets, importFiles, importFromURL, resetAssets, purgeProjectMedia } from './media.js';
import { play, pause, seek, toggle, setFrameRenderer, initAudio, AudioBus } from './playback.js';
import { renderFrame, clipBBox, topClipAt } from './render.js';
import { transformAt, hasKeys, setKey } from './keyframes.js';
import { openMenu } from './contextmenu.js';
import { transcribeProject, WHISPER_MODELS } from './whisper.js';
import { initPreviewTools, snapMoveBox, clearSnapGuides, refreshOverlay, relayoutPreviewTools, maskEditState } from './previewtools.js';
import { exportVideo, frameBlob } from './exporter.js';
import { exportFast, fastExportSupported, exportFormatsSupport } from './fastexport.js';
import { on, emit } from './bus.js';
import { h, clamp, tc, download, pickFile, debounce, uid } from './util.js';
import { listProjects, loadProjectRow, deleteProjectRow, saveProjectRow, loadSettings, saveSettings, delFolderLink, mediaSizeOfProject } from './db.js';

let previewCtx = null;
let pending = false;

/* -------------------------------- preview -------------------------------- */
function fitPreview() {
  const p = S.project;
  if (!p) return;
  const wrap = document.getElementById('stageInner');
  const cv = document.getElementById('preview');
  const availW = Math.max(160, wrap.clientWidth - 28);
  const availH = Math.max(100, wrap.clientHeight - 28);
  const ar = p.width / p.height;
  let dw = availW, dh = dw / ar;
  if (dh > availH) { dh = availH; dw = dh * ar; }
  cv.style.width = Math.round(dw) + 'px';
  cv.style.height = Math.round(dh) + 'px';
  const rh = Math.min(p.height, S.previewMax);
  const rw = Math.max(2, Math.round(rh * ar));
  if (cv.width !== rw || cv.height !== rh) {
    cv.width = rw; cv.height = rh;
    previewCtx = cv.getContext('2d');
  }
  relayoutPreviewTools();
  renderPreview(S.time);
}

function renderPreview(t = S.time) {
  const cv = document.getElementById('preview');
  if (!cv || !S.project) return;
  if (S.exporting) return;
  previewCtx ||= cv.getContext('2d');
  try { renderFrame(previewCtx, cv.width, cv.height, t); } catch (e) { console.warn(e); }
  const hint = document.getElementById('dropHint');
  if (hint) hint.style.display = scopeClips().length ? 'none' : 'grid';
}

function requestRender() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => { pending = false; renderPreview(S.time); });
}

/* -------------------------------- modais -------------------------------- */
export function openModal(title, build, opts = {}) {
  document.querySelectorAll('.overlay').forEach((o) => o.remove());
  const overlay = h('div.overlay');
  const box = h('div.modal', { style: { width: (opts.width || 480) + 'px' } });
  const close = () => overlay.remove();
  box.append(h('header.modal-head', h('span', title), h('button.icon-btn', { onclick: close, title: 'Fechar' }, '×')));
  const bodyEl = h('div.modal-body');
  box.append(bodyEl);
  if (opts.footer) box.append(h('footer.modal-foot', opts.footer));
  overlay.append(box);
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
  document.body.append(overlay);
  build(bodyEl, close);
  return close;
}

function closeModals() { document.querySelectorAll('.overlay').forEach((o) => o.remove()); }

/* ------------------------------- toolbar ------------------------------- */
function updateToolbar() {
  document.getElementById('btnUndo').disabled = !canUndo();
  document.getElementById('btnRedo').disabled = !canRedo();
  document.getElementById('btnSnap').classList.toggle('on', S.snap);
  const pb = document.getElementById('btnPlay');
  pb.classList.toggle('playing', S.playing);
  pb.innerHTML = `<svg class="ic"><use href="#i-${S.playing ? 'pause' : 'play'}"/></svg>`;
  document.getElementById('projectName').value = S.project?.name || '';
  document.getElementById('saveState').textContent = S.dirty ? 'editando…' : 'salvo';
  const p = S.project;
  if (p) document.getElementById('projInfo').textContent = `${p.width}×${p.height} · ${p.fps}fps`;
}

/* ------------------------------ modo projeto ------------------------------ */
function reloadProject() {
  renderTimeline();
  renderInspector(true);
  renderPanel();
  fitPreview();
  updateToolbar();
  updatePlayhead();
  document.getElementById('tlTime').textContent = tc(S.time);
}

/* ------------------------------- modais UI ------------------------------- */
function projectModal() {
  openModal('Projetos', (body, close) => {
    const rows = listProjects();
    const list = h('div.proj-list');
    const fmtWeight = (bytes) => {
      const mb = bytes / (1024 * 1024);
      return mb >= 1024 ? (mb / 1024).toFixed(2) + ' GB' : mb >= 10 ? mb.toFixed(1) + ' MB' : mb.toFixed(2) + ' MB';
    };
    for (const r of rows) {
      const sizeEl = h('div.proj-size', 'calculando…');
      const jsonBytes = new Blob([localStorage.getItem('sc.p.' + r.id) || '']).size;
      mediaSizeOfProject(r.id)
        .then((mediaBytes) => { sizeEl.textContent = fmtWeight(jsonBytes + mediaBytes) + ' no armazenamento'; })
        .catch(() => { sizeEl.textContent = fmtWeight(jsonBytes) + ' no armazenamento'; });
      const row = h('div.proj-row',
        h('div.proj-main',
          h('div.proj-name', r.name || 'Sem título'),
          h('div.proj-meta', `${r.w || '?'}×${r.h || '?'} · ${new Date(r.updatedAt).toLocaleString('pt-BR')}`),
          sizeEl),
        h('div.proj-actions',
          h('button.btn.sm', { onclick: () => { window.__scOpenProject(r.id); close(); } }, 'Abrir'),
          h('button.btn.sm.ghost', {
            onclick: async () => {
              const wasActive = r.id === S.project?.id;
              await purgeProjectMedia(r.id);
              deleteProjectRow(r.id);
              delFolderLink(r.id).catch(() => { });
              if (wasActive) {
                const next = listProjects()[0];
                if (next) await window.__scOpenProject(next.id);
                else window.__scNewProject();
              }
              close();
              projectModal();
            },
          }, 'Excluir')),
      );
      list.append(row);
    }
    if (!rows.length) list.append(h('div.pane-empty', 'Nenhum projeto salvo ainda.'));
    body.append(list);
    body.append(h('div.divider'));
    body.append(h('div.row.btns',
      h('button.btn.primary', { onclick: () => { window.__scNewProject(); close(); } }, '+ Novo projeto'),
      h('button.btn', { onclick: () => {
        const blob = new Blob([JSON.stringify(S.project, null, 2)], { type: 'application/json' });
        download(blob, (S.project.name || 'projeto') + '.steincut.json');
      } }, 'Exportar .json'),
      h('button.btn', { onclick: async () => {
        const [f] = await pickFile({ accept: '.json,application/json' });
        if (!f) return;
        try {
          const p = migrate(JSON.parse(await f.text()));
          p.id = 'p_' + uid();
          p.name = p.name || 'Importado';
          setProject(p); saveProjectRow(p);
          resetAssets();
          await restoreAssets(p);
          reloadProject(); close(); toast('Projeto importado');
        } catch (e) { toast('JSON inválido', 'err'); }
      } }, 'Importar .json'),
      h('button.btn.ghost', { onclick: () => { close(); settingsModal(); } }, 'Configurações'),
    ));
  }, { width: 560 });
}

function settingsModal() {
  const p = S.project;
  openModal('Configurações do projeto', (body, close) => {
    const presets = [
      [1920, 1080, 'Full HD 16:9'], [1080, 1920, 'Vertical 9:16'], [1080, 1080, 'Quadrado 1:1'],
      [1280, 720, 'HD 16:9'], [3840, 2160, '4K 16:9'], [1080, 1350, 'Retrato 4:5'],
    ];
    const wIn = h('input.num.wide', { type: 'number', value: p.width, min: 16, step: 2 });
    const hIn = h('input.num.wide', { type: 'number', value: p.height, min: 16, step: 2 });
    const bg = h('input.color', { type: 'color', value: p.bg || '#000000' });
    const mode = h('select.sel.full',
      h('option', { value: 'scale' }, 'Escalar (contain)'),
      h('option', { value: 'stretch' }, 'Esticar (stretch)'),
      h('option', { value: 'anchor' }, 'Ancorar conteúdo'),
    );
    const anchor = h('select.sel.full',
      ['center', 'top', 'bottom', 'left', 'right'].map((a) => h('option', { value: a }, a)),
    );
    body.append(
      h('div.field', h('label', 'Resolução'), h('div.row2', wIn, h('span.x', '×'), hIn)),
      h('div.chips', presets.map(([w, hh, label]) => h('button.chip', {
        onclick: () => { wIn.value = w; hIn.value = hh; },
      }, label))),
      h('div.field', h('label', 'Fundo'), bg),
      h('div.field', h('label', 'Ao mudar o tamanho, as camadas'), mode),
      h('div.field', h('label', 'Âncora (modo ancorar)'), anchor),
      h('p.hint', 'Dica: 1080×1920 para Reels/Stories, 1080×1350 para feed do Instagram.'),
      h('div.row.btns',
        h('button.btn.primary', { onclick: () => {
          const nw = parseInt(wIn.value) || p.width;
          const nh = parseInt(hIn.value) || p.height;
          p.bg = bg.value;
          if (nw !== p.width || nh !== p.height) resizeProject(nw, nh, mode.value, anchor.value);
          else touch('settings');
          reloadProject();
          close();
        } }, 'Aplicar'),
        h('button.btn', { onclick: () => {
          for (const c of S.project.clips) { if (c.type !== 'text') { c.transform.scale = 1; c.transform.x = 0; c.transform.y = 0; } }
          touch('refit');
          close();
        } }, 'Reenquadrar tudo'),
      ),
    );
  });
}

function exportModal() {
  const p = S.project;
  openModal('Exportar', (body, close) => {
    const dur = contentDuration();
    const fastOK = fastExportSupported();
    const res = h('select.sel.full',
      h('option', { value: p.width + 'x' + p.height }, `Projeto — ${p.width}×${p.height}`),
      h('option', { value: '1080x1920' }, '1080×1920 (vertical)'),
      h('option', { value: '1920x1080' }, '1920×1080 (horizontal)'),
      h('option', { value: '1080x1080' }, '1080×1080 (quadrado)'),
      h('option', { value: '720x1280' }, '720×1280 (leve)'),
    );
    const fps = h('select.sel.full', [24, 30, 60].map((f) => h('option', { value: f, selected: f === (p.fps || 30) }, f + ' fps')));
    const q = h('select.sel.full',
      h('option', { value: '4000000' }, 'Boa · 4 Mbps'),
      h('option', { value: '8000000', selected: true }, 'Alta · 8 Mbps'),
      h('option', { value: '16000000' }, 'Máxima · 16 Mbps'),
    );
    const audio = h('input', { type: 'checkbox', checked: true });
    const mode = h('select.sel.full',
      h('option', { value: 'fast', disabled: !fastOK }, fastOK ? 'Rápido — WebCodecs' : 'Rápido — indisponível neste navegador'),
      h('option', { value: 'realtime' }, 'Tempo real — grava a prévia'),
    );
    if (!fastOK) mode.value = 'realtime';
    const fmt = h('select.sel.full',
      h('option', { value: 'mp4' }, 'MP4 — H.264 + AAC (compatível)'),
      h('option', { value: 'webm' }, 'WebM — VP9 + Opus'),
    );
    const prog = h('div.progress', h('div.bar', { style: { width: '0%' } }));
    const status = h('div.export-status', '');
    const updateStatus = () => {
      const ext = mode.value === 'fast' ? fmt.value.toUpperCase() : 'WebM';
      status.textContent = mode.value === 'fast'
        ? `Duração ${tc(dur)} · ${ext} quadro a quadro (WebCodecs) — não grava em tempo real`
        : `Duração ${tc(dur)} · gravação em tempo real (WebM)`;
    };
    mode.onchange = () => {
      fmt.disabled = mode.value !== 'fast';
      updateStatus();
    };
    fmt.onchange = updateStatus;
    fmt.disabled = mode.value !== 'fast';
    updateStatus();
    // Sonda os codecs deste navegador e desabilita o que não dá para gerar.
    if (fastOK) {
      exportFormatsSupport().then((sup) => {
        for (const opt of fmt.options) {
          const ok = sup[opt.value];
          opt.disabled = !ok;
          if (!ok) opt.textContent += ' — indisponível';
        }
        if (!sup[fmt.value]) {
          const other = fmt.value === 'mp4' ? 'webm' : 'mp4';
          if (sup[other]) fmt.value = other;
        }
        updateStatus();
      }).catch(() => { });
    }

    let cancelFlag = false;
    const cancelBtn = h('button.btn', { onclick: () => { cancelFlag = true; status.textContent = 'Cancelando…'; } }, 'Cancelar');
    cancelBtn.style.display = 'none';
    const startBtn = h('button.btn.primary', { style: { flex: '1' } }, 'Começar exportação');

    startBtn.addEventListener('click', async () => {
      const [w, hh] = res.value.split('x').map(Number);
      const fast = mode.value === 'fast';
      startBtn.disabled = true;
      cancelBtn.style.display = '';
      startBtn.textContent = fast ? 'Renderizando…' : 'Gravando… não feche a aba';
      cancelFlag = false;
      S.exporting = true;
      const onProg = (v) => {
        prog.querySelector('.bar').style.width = Math.round(v * 100) + '%';
        status.textContent = `${fast ? 'Renderizando' : 'Gravando'} ${Math.round(v * 100)}%`;
      };
      try {
        const blob = fast
          ? await exportFast(
            { width: w, height: hh, fps: +fps.value, bitrate: +q.value, audio: audio.checked, format: fmt.value },
            onProg,
            () => cancelFlag,
          )
          : await exportVideo(
            { width: w, height: hh, fps: +fps.value, bitrate: +q.value, audio: audio.checked },
            onProg,
            () => cancelFlag,
          );
        if (blob) {
          const ext = fast ? (fmt.value === 'webm' ? 'webm' : 'mp4') : 'webm';
          download(blob, `${(S.project.name || 'stein').replace(/\s+/g, '-')}.${ext}`);
          status.textContent = `Pronto! Arquivo baixado (${ext.toUpperCase()}).`;
          toast('Exportação concluída');
        } else status.textContent = 'Cancelado.';
      } catch (e) {
        console.error(e);
        status.textContent = 'Erro: ' + e.message + (fast ? ' — tente o modo Tempo real.' : '');
      }
      if (AudioBus.speakers) AudioBus.speakers.gain.value = 1;
      S.exporting = false;
      requestRender();
      startBtn.disabled = false;
      cancelBtn.style.display = 'none';
      startBtn.textContent = 'Exportar novamente';
    });

    body.append(
      h('div.field', h('label', 'Modo'), mode),
      h('div.field', h('label', 'Formato'), fmt),
      h('div.field', h('label', 'Resolução'), res),
      h('div.row2',
        h('div.field', h('label', 'FPS'), fps),
        h('div.field', h('label', 'Qualidade'), q)),
      h('div.field', h('label.inline', audio, ' Incluir áudio')),
      prog, status,
      h('div.row2', startBtn, cancelBtn),
      h('div.divider'),
      h('button.btn.wide', { onclick: async () => {
        const b = await frameBlob(p.width, p.height);
        download(b, 'frame.png');
      } }, 'Exportar frame atual (PNG)'),
      h('p.hint', 'No modo rápido o áudio é mixado offline e o vídeo é codificado quadro a quadro. MP4 (H.264 + AAC) sai pronto para Instagram/WhatsApp; WebM é o plano B. Em projetos com muitos vídeos o ganho depende do "seek" do navegador. O modo tempo real usa MediaRecorder (WebM) e é o mais compatível.'),
    );
  }, { width: 540 });
}

function helpModal() {
  openModal('Atalhos & sobre', (body) => {
    const keys = [
      ['Espaço', 'Play / pause'],
      ['B', 'Cortar no playhead (split)'],
      ['Q', 'Cortar tudo à esquerda do playhead'],
      ['W', 'Cortar tudo à direita do playhead'],
      ['S', 'Liga/desliga ímã (snap)'],
      ['T', 'Adicionar texto'],
      ['Del', 'Excluir clipes ou camadas selecionadas'],
      ['Ctrl+Z / Ctrl+Y', 'Desfazer / refazer'],
      ['Ctrl+D', 'Duplicar clipes'],
      ['Ctrl+C / X / V', 'Copiar / recortar / colar clipes'],
      ['Ctrl+A', 'Selecionar todos os clipes'],
      ['Ctrl+G', 'Agrupar camadas (Shift+G desagrupa)'],
      ['Arrastar camada', 'Reordenar (grupo leva as filhas)'],
      ['Alt+↑ / Alt+↓', 'Mover camada para cima / baixo'],
      ['← →', '1 frame (Shift = 1s)'],
      ['+ / −', 'Zoom na timeline'],
      ['Ctrl + scroll', 'Zoom na timeline'],
      ['Arrastar clipe', 'Mover (e trocar de camada)'],
      ['Bordas do clipe', 'Aparar (trim)'],
      ['Arrastar no preview', 'Mover a camada selecionada'],
      ['Duplo clique na camada', 'Renomear'],
      ['Botão direito', 'Menu de contexto (clipe, camada, keyframe ou timeline)'],
      ['Botão direito no clipe', 'Criar clipe composto (2+ selecionados) / abrir / desfazer'],
      ['Duplo clique no composto', 'Editar só o conteúdo dele na timeline'],
      ['Esc dentro do composto', 'Voltar um nível (até o projeto)'],
      ['Botão direito no diamante', 'Curva personalizada (bezier) do keyframe'],
      ['Painel Modelos', 'Aplicar modelos prontos ou salvar a seleção como modelo'],
      ['Diamante no inspetor', 'Liga o keyframe do atributo no playhead'],
      ['Diamante na linha de keyframe', 'Arraste para mover; botão direito para suavizar/excluir'],
      ['Duplo clique na linha', 'Adicionar keyframe naquele ponto'],
      ['Ctrl/Shift + clique na camada', 'Selecionar várias camadas'],
    ];
    body.append(h('table.keys', keys.map(([k, v]) => h('tr', h('td.k', k), h('td', v)))));
    body.append(h('div.divider'));
    body.append(h('p.hint', 'SteinCut v0.10.32 — editor de vídeo local. Nada é enviado para servidores: mídia no IndexedDB, projetos no localStorage, render no seu navegador.'));
    body.append(h('p.hint', 'API de plugins: window.SteinCut — veja plugins/exemplo.js.'));
  });
}

/* -------------------------------- preview drag -------------------------------- */
function bindPreview() {
  const cv = document.getElementById('preview');
  cv.addEventListener('pointerdown', (e) => {
    if (!S.project || !S.project.clips.length) return;
    const rect = cv.getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * S.project.width;
    const py = ((e.clientY - rect.top) / rect.height) * S.project.height;
    const unionBBox = (list) => {
      const bs = list.map(clipBBox).filter(Boolean);
      if (!bs.length) return null;
      const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y));
      const x1 = Math.max(...bs.map((b) => b.x + b.w)), y1 = Math.max(...bs.map((b) => b.y + b.h));
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    };
    const editable = (c) => c && c.type !== 'audio' && c.type !== 'filter';
    let clips = S.sel.map((id) => clipById(id)).filter(editable);
    let bb = unionBBox(clips);
    if (!bb || px < bb.x - 6 || px > bb.x + bb.w + 6 || py < bb.y - 6 || py > bb.y + bb.h + 6) {
      const top = topClipAt(S.time);
      if (!top) { clearSelection(); return; }
      select([top.id], top.trackId);
      clips = [top].filter(editable);
    }
    if (!clips.length) return;
    const bases = clips.map((c) => {
      const local = clamp(S.time - c.start, 0, c.dur);
      const at = transformAt(c, local);
      return { c, x: at.x || 0, y: at.y || 0, local, animX: hasKeys(c, 'transform.x'), animY: hasKeys(c, 'transform.y') };
    });
    bb = unionBBox(clips);
    // máscara do clipe selecionado (abas do preview)
    const mstate = maskEditState();
    const mc = clips.length === 1 && clips[0].mask?.on && mstate.clipId === clips[0].id ? clips[0] : null;
    const maskMode0 = mc ? mstate.mode : '';
    const mask0 = mc ? { x: mc.mask.x, y: mc.mask.y } : null;
    const pw = S.project.width, ph = S.project.height;
    const setMaskXY = (mx, my) => {
      mc.mask.x = clamp(mx, 0, Math.max(0, 1 - mc.mask.w));
      mc.mask.y = clamp(my, 0, Math.max(0, 1 - mc.mask.h));
      const local = clamp(S.time - mc.start, 0, mc.dur);
      if (hasKeys(mc, 'mask.x')) setKey(mc, 'mask.x', local, mc.mask.x);
      if (hasKeys(mc, 'mask.y')) setKey(mc, 'mask.y', local, mc.mask.y);
    };
    snapshot();
    const cx = e.clientX, cy = e.clientY;
    const k = S.project.width / rect.width;
    try { cv.setPointerCapture(e.pointerId); } catch { }
    cv.classList.add('dragging');
    const move = (ev) => {
      let ddx = (ev.clientX - cx) * k;
      let ddy = (ev.clientY - cy) * k;
      // aba Máscara: move só a máscara
      if (mc && maskMode0 === 'mask') {
        setMaskXY(mask0.x + ddx / pw, mask0.y + ddy / ph);
        renderPreview(S.time);
        refreshOverlay();
        return;
      }
      if (bb) {
        const sn = snapMoveBox({ ...bb, x: bb.x + ddx, y: bb.y + ddy }, clips.map((c) => c.id));
        ddx += sn.dx;
        ddy += sn.dy;
      }
      for (const b of bases) {
        const nx = Math.round(b.x + ddx);
        const ny = Math.round(b.y + ddy);
        b.c.transform.x = nx;
        b.c.transform.y = ny;
        if (b.animX) setKey(b.c, 'transform.x', b.local, nx);
        if (b.animY) setKey(b.c, 'transform.y', b.local, ny);
      }
      // aba Mascarado: a máscara acompanha o elemento
      if (mc && maskMode0 === 'masked') {
        const b0 = bases[0];
        const rx = Math.round(b0.x + ddx) - b0.x;
        const ry = Math.round(b0.y + ddy) - b0.y;
        setMaskXY(mask0.x + rx / pw, mask0.y + ry / ph);
      }
      renderPreview(S.time);
      refreshOverlay();
    };
    const up = () => {
      cv.removeEventListener('pointermove', move);
      cv.removeEventListener('pointerup', up);
      cv.classList.remove('dragging');
      clearSnapGuides();
      touch('edit');
      renderInspector();
    };
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
  });

  cv.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const top = topClipAt(S.time);
    openMenu(e.clientX, e.clientY, [
      { label: 'Adicionar texto no playhead', icon: 'text', action: () => addTextClip('title') },
      top && top.type !== 'audio'
        ? { label: 'Selecionar clipe do topo', icon: 'layers', action: () => select([top.id], top.trackId) }
        : null,
      { separator: true },
      {
        label: 'Exportar frame atual (PNG)', icon: 'download',
        action: async () => {
          const b = await frameBlob(S.project.width, S.project.height);
          download(b, 'frame.png');
        },
      },
      { label: 'Ajustar zoom da timeline', icon: 'fit', action: () => setZoomFit() },
    ]);
  });
}

/* -------------------------------- arquivos -------------------------------- */
function bindDrop() {
  let depth = 0;
  document.addEventListener('dragenter', (e) => { e.preventDefault(); depth++; document.body.classList.add('dropping'); });
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('dragleave', () => { depth--; if (depth <= 0) { depth = 0; document.body.classList.remove('dropping'); } });
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dropping');
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    const media = files.filter((f) => /^(video|audio|image)\//.test(f.type));
    if (media.length) {
      const list = await importFiles(media);
      renderPanel();
      if (list.length) { toast(`${list.length} arquivo(s) importados`); for (const a of list) addAssetToTimeline(a); }
    }
  });
}

/* --------------------------------- ações --------------------------------- */
function bindUI() {
  const $ = (id) => document.getElementById(id);
  $('btnUndo').onclick = () => undo();
  $('btnRedo').onclick = () => redo();
  $('btnPlay').onclick = () => toggle();
  $('btnSplit').onclick = () => splitAtPlayhead();
  $('btnTrimL').onclick = () => trimToPlayhead('left');
  $('btnTrimR').onclick = () => trimToPlayhead('right');
  $('btnDelete').onclick = () => deleteAnySelection();
  $('btnSnap').onclick = () => { S.snap = !S.snap; updateToolbar(); };
  $('btnImport').onclick = () => addAssetFromFile();
  $('btnProjects').onclick = projectModal;
  $('btnSettings').onclick = settingsModal;
  $('btnExport').onclick = exportModal;
  $('btnHelp').onclick = helpModal;
  $('addTrack').onclick = () => { addLayerTrack('layer'); toast('Nova camada'); };
  $('addFilterTrack').onclick = () => { addLayerTrack('filter'); toast('Camada de filtro criada — adicione um efeito na aba Efeitos'); };
  $('zoomIn').onclick = () => zoomBy(1.2);
  $('zoomOut').onclick = () => zoomBy(1 / 1.2);
  $('btnFit').onclick = () => setZoomFit();
  $('btnFull').onclick = () => {
    const el = document.getElementById('stageInner');
    document.fullscreenElement ? document.exitFullscreen() : el.requestFullscreen?.();
  };
  $('previewQuality').onchange = (e) => {
    S.previewMax = +e.target.value;
    saveSettings({ ...loadSettings(), previewMax: S.previewMax });
    fitPreview();
  };
  $('loopChk').onchange = (e) => { S.loop = e.target.checked; };
  $('projectName').onchange = (e) => { S.project.name = e.target.value || 'Sem título'; touch('rename'); };
  $('projectName').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
  window.addEventListener('resize', debounce(fitPreview, 150));
  window.addEventListener('beforeunload', () => { try { if (S.project) saveProjectRow(S.project); } catch { } });
}

/* --------------------------- painéis redimensionáveis --------------------------- */
function bindSplitters() {
  const root = document.getElementById('app');
  const mainEl = document.querySelector('.main');
  const leftEl = document.querySelector('.left');
  const rightEl = document.querySelector('.right');
  const bottomEl = document.querySelector('.bottom');
  const st = loadSettings();
  const setVar = (name, v) => root.style.setProperty(name, Math.round(v) + 'px');
  if (st.leftW) setVar('--left-w', st.leftW);
  if (st.rightW) setVar('--right-w', st.rightW);
  if (st.bottomH) setVar('--bottom-h', st.bottomH);

  const saveLayout = () => {
    const s = loadSettings();
    s.leftW = Math.round(leftEl.getBoundingClientRect().width);
    s.rightW = Math.round(rightEl.getBoundingClientRect().width);
    s.bottomH = Math.round(bottomEl.getBoundingClientRect().height);
    saveSettings(s);
  };

  const onDrag = (handle, startFn, moveFn) => {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const s0 = startFn();
      const x0 = e.clientX, y0 = e.clientY;
      handle.classList.add('dragging');
      const move = (ev) => moveFn(ev.clientX - x0, ev.clientY - y0, s0);
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        handle.classList.remove('dragging');
        saveLayout();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    });
  };

  onDrag(document.getElementById('splitLeft'),
    () => leftEl.getBoundingClientRect().width,
    (dx, dy, w0) => {
      setVar('--left-w', clamp(w0 + dx, 180, Math.max(180, mainEl.clientWidth - 340)));
      fitPreview();
    });
  onDrag(document.getElementById('splitRight'),
    () => rightEl.getBoundingClientRect().width,
    (dx, dy, w0) => {
      setVar('--right-w', clamp(w0 - dx, 220, Math.max(220, mainEl.clientWidth - 300)));
      fitPreview();
    });
  onDrag(document.getElementById('splitBottom'),
    () => bottomEl.getBoundingClientRect().height,
    (dx, dy, h0) => {
      setVar('--bottom-h', clamp(h0 - dy, 120, Math.max(120, window.innerHeight - 180)));
      fitPreview();
    });
}

function bindKeys() {
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    const typing = ['input', 'textarea', 'select'].includes(tag) || e.target.isContentEditable;
    if (e.key === 'Escape') {
      const hadOverlay = !!document.querySelector('.overlay');
      closeModals();
      if (!typing && !hadOverlay && S.scope.length) { exitCompound(); return; }
      if (!typing) clearSelection();
      return;
    }
    // Espaço SEMPRE toca/pausa o preview, exceto ao digitar texto
    if (e.key === ' ') {
      const el = e.target;
      const textEntry = !!el?.isContentEditable
        || el?.tagName === 'TEXTAREA'
        || (el?.tagName === 'INPUT' && /^(text|search|url|email|password)$/i.test(el.type || 'text'));
      if (!textEntry) { e.preventDefault(); toggle(); return; }
    }
    if (typing) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saveProjectRow(S.project); toast('Projeto salvo'); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSelection(); return; }
    if (mod && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      const n = copySelection();
      if (n) toast(`${n} clipe${n === 1 ? '' : 's'} copiado${n === 1 ? '' : 's'}`);
      return;
    }
    if (mod && e.key.toLowerCase() === 'x') { e.preventDefault(); cutSelection(); return; }
    if (mod && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteClipboard(S.time); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selectAllClips(); return; }
    if (mod && e.key.toLowerCase() === 'g') {
      e.preventDefault();
      if (!S.selTracks.length) return;
      snapshot();
      if (e.shiftKey) {
        if (ungroupTracks(S.selTracks)) touch('track');
        else S.history.pop();
      } else {
        const g = groupTracks(S.selTracks);
        if (g) { selectTracks([g.id], g.id); touch('track'); }
        else S.history.pop();
      }
      return;
    }
    if (mod) return;
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const id = S.selTracks[0] || S.selTrack;
      if (!id) return;
      snapshot();
      if (moveTrackOrder(id, e.key === 'ArrowUp' ? -1 : 1)) touch('track');
      else S.history.pop();
      return;
    }
    switch (e.key) {
      case 'b': case 'B': splitAtPlayhead(); break;
      case 'q': case 'Q': trimToPlayhead('left'); break;
      case 'w': case 'W': trimToPlayhead('right'); break;
      case 'Delete': case 'Backspace': e.preventDefault(); deleteAnySelection(); break;
      case 's': case 'S': S.snap = !S.snap; updateToolbar(); break;
      case 't': case 'T': addTextClip('title'); break;
      case 'ArrowLeft': e.preventDefault(); seek(S.time - (e.shiftKey ? 1 : 1 / (S.project?.fps || 30))); break;
      case 'ArrowRight': e.preventDefault(); seek(S.time + (e.shiftKey ? 1 : 1 / (S.project?.fps || 30))); break;
      case '+': case '=': zoomBy(1.2); break;
      case '-': zoomBy(1 / 1.2); break;
      case 'Home': seek(0); break;
      case 'End': seek(projectDuration()); break;
    }
  });
}

/* ------------------------------ plug-ins API ------------------------------ */
function setupAPI() {
  const api = {
    version: '0.10.32',
    get project() { return S.project; },
    state: S,
    assets,
    addText(text, opts = {}) { return addTextClip(opts.preset || 'title', opts.at ?? S.time, text); },
    addAsset(assetId, at = S.time, dur) {
      const a = assets.get(assetId);
      if (!a) return null;
      const c = addAssetToTimeline(a, at);
      if (dur) { c.dur = dur; touch('plugin'); }
      return c;
    },
    addClip(clip) { snapshot(); scopeClips().push(clip); touch('plugin'); return clip; },
    mutate(label, fn) { snapshot(); fn(); touch(label || 'plugin'); },
    snapshot, touch,
    newClip, newTrack,
    importFiles, importURL: importFromURL,
    addFilter: (adj, dur) => addFilterClip(adj, dur),
    whisper: {
      models: WHISPER_MODELS,
      transcribe: (opts) => transcribeProject(opts),
      captions: (segments, base) => addCaptionSegments(segments, base),
      exportSrt: () => exportSrt(),
    },
    exportFast: (opts = {}, onProgress) => exportFast(opts, onProgress),
    exportVideo: (opts = {}, onProgress) => exportVideo(opts, onProgress),
    exportFrame: (w, h) => frameBlob(w, h),
    fastExportSupported,
    exportFormatsSupport,
    split: splitAtPlayhead,
    seek, play, pause, toggle,
    render: requestRender,
    reload: reloadProject,
    toast, on, emit,
    commands: {},
    command(name, fn) { this.commands[name] = fn; },
    run(name, ...args) { return this.commands[name]?.(...args); },
    openModal,
  };
  window.SteinCut = api;
}

/* --------------------------------- boot --------------------------------- */
async function boot() {
  const p = loadLastProject();
  await restoreAssets(p);
  S.previewMax = loadSettings().previewMax || 720;
  document.getElementById('previewQuality').value = String(S.previewMax);

  initTimeline();
  initInspector();
  initPanels();
  bindUI();
  bindSplitters();
  bindKeys();
  bindPreview();
  bindDrop();
  initPreviewTools(renderPreview);
  setupAPI();

  on('project', (reason) => {
    const structural = !['edit', 'drag', 'trans', 'caption', 'rename', 'key'].includes(reason);
    if (structural) renderTimeline();
    else {
      syncSelection();
      refreshGroupSpans();
      // velocidade, reverse, duração e trim mudam frames/onda
      scheduleFilmRefresh();
      if (reason !== 'drag') refreshWaveforms();
    }
    requestRender();
    updateToolbar();
    if (reason !== 'drag') renderInspector(reason === 'restore');
  });
  on('selection', () => { syncSelection(); syncKeyRows(); renderInspector(); updateToolbar(); });
  on('scope', () => { renderTimeline(); renderInspector(); updateToolbar(); });
  on('time', () => updatePlayhead());
  on('play', () => { updateToolbar(); requestRender(); });
  on('saved', () => { document.getElementById('saveState').textContent = 'salvo'; });
  on('assets', () => renderPanel());
  on('wave', (a) => { refreshWaveforms(); refreshAssetWave(a); });
  on('frames', () => scheduleFilmRefresh());
  on('restructure', () => renderTimeline());
  on('seeked', () => requestRender());
  on('elementdata', () => requestRender());
  on('history', () => updateToolbar());

  setFrameRenderer((t) => { renderPreview(t); });
  reloadProject();
  window.__scNewProject = () => {
    const np = newProject({ name: 'Novo projeto' });
    setProject(np);
    resetAssets();
    saveProjectRow(np);
    reloadProject();
    toast('Projeto criado');
  };
  window.__scOpenProject = async (id) => {
    const row = loadProjectRow(id);
    if (!row) { toast('Projeto não encontrado', 'err'); return; }
    const proj = migrate(row);
    setProject(proj);
    resetAssets();
    await restoreAssets(proj);
    reloadProject();
    toast('Projeto aberto: ' + proj.name);
  };
  console.log('%cSteinCut v0.10.32', 'color:#b5f24b;font-weight:700', '— pronto. API em window.SteinCut');
}

document.addEventListener('DOMContentLoaded', boot);
