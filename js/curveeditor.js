/**
 * Editor de curva de suavização (cubic-bezier) de um keyframe.
 * Abre um modal com a curva arrastável, presets e prévia animada.
 */
import { h } from './util.js';
import { snapshot, touch } from './state.js';
import { easeControls, EASE_PRESETS, cubicBezier } from './keyframes.js';

const dpr = () => window.devicePixelRatio || 1;
const round = (v) => Math.round(v * 100) / 100;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const css = (cb) => `cubic-bezier(${cb.map(round).join(', ')})`;

export function openCurveEditor(key, done) {
  if (!key) return;
  let cb = easeControls(key).map(clamp01);

  const overlay = h('div.overlay');
  const box = h('div.modal.ce-modal', { style: { width: '316px' } });
  const close = () => { overlay.remove(); };

  box.append(h('header.modal-head',
    h('span', 'Curva de suavização'),
    h('button.icon-btn', { onclick: close, title: 'Fechar' }, '×')));

  const body = h('div.modal-body.ce-body');

  /* canvas da curva */
  const CV = 264, PAD = 26;
  const cv = h('canvas.ce-canvas');
  const scale = dpr();
  cv.width = CV * scale;
  cv.height = CV * scale;
  cv.style.width = CV + 'px';
  cv.style.height = CV + 'px';
  const cx = cv.getContext('2d');
  cx.setTransform(scale, 0, 0, scale, 0, 0);

  const px = (x) => PAD + x * (CV - PAD * 2);
  const py = (y) => CV - PAD - y * (CV - PAD * 2);

  function draw() {
    cx.clearRect(0, 0, CV, CV);
    cx.fillStyle = '#0b0e12';
    cx.fillRect(0, 0, CV, CV);
    // grade
    cx.strokeStyle = '#1e232a';
    cx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
      const g = i / 4;
      cx.beginPath(); cx.moveTo(px(g), py(0)); cx.lineTo(px(g), py(1)); cx.stroke();
      cx.beginPath(); cx.moveTo(px(0), py(g)); cx.lineTo(px(1), py(g)); cx.stroke();
    }
    // diagonal
    cx.strokeStyle = '#2a303a';
    cx.setLineDash([4, 4]);
    cx.beginPath(); cx.moveTo(px(0), py(0)); cx.lineTo(px(1), py(1)); cx.stroke();
    cx.setLineDash([]);
    // curva
    cx.strokeStyle = '#b5f24b';
    cx.lineWidth = 2;
    cx.beginPath();
    for (let i = 0; i <= 64; i++) {
      const p = i / 64;
      const y = cubicBezier(p, cb[0], cb[1], cb[2], cb[3]);
      const X = px(p), Y = py(Math.max(0, Math.min(1, y)));
      if (i === 0) cx.moveTo(X, Y); else cx.lineTo(X, Y);
    }
    cx.stroke();
    // hastes e controles
    const pts = [[0, 0], [cb[0], cb[1]], [1, 1], [cb[2], cb[3]]];
    cx.strokeStyle = 'rgba(94, 200, 255, .5)';
    cx.lineWidth = 1;
    cx.beginPath(); cx.moveTo(px(pts[0][0]), py(pts[0][1])); cx.lineTo(px(pts[1][0]), py(pts[1][1])); cx.stroke();
    cx.beginPath(); cx.moveTo(px(pts[2][0]), py(pts[2][1])); cx.lineTo(px(pts[3][0]), py(pts[3][1])); cx.stroke();
    for (const [i, p] of [[1, pts[1]], [3, pts[3]]]) {
      cx.beginPath();
      cx.arc(px(p[0]), py(p[1]), 6, 0, Math.PI * 2);
      cx.fillStyle = i === 1 ? '#5ec8ff' : '#ff9e6b';
      cx.fill();
      cx.strokeStyle = '#0b0e12';
      cx.lineWidth = 2;
      cx.stroke();
    }
  }

  let drag = 0;
  const pos = (e) => {
    const r = cv.getBoundingClientRect();
    return {
      x: clamp01((e.clientX - r.left - PAD) / (CV - PAD * 2)),
      y: clamp01(1 - (e.clientY - r.top - PAD) / (CV - PAD * 2)),
    };
  };
  cv.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const p = pos(e);
    const d1 = Math.hypot(p.x - cb[0], p.y - cb[1]);
    const d2 = Math.hypot(p.x - cb[2], p.y - cb[3]);
    drag = d1 <= d2 ? 0 : 1;
    cv.setPointerCapture(e.pointerId);
    cv.dispatchEvent(new PointerEvent('pointermove', { clientX: e.clientX, clientY: e.clientY, pointerId: e.pointerId }));
  });
  cv.addEventListener('pointermove', (e) => {
    if (!cv.hasPointerCapture?.(e.pointerId)) return;
    const p = pos(e);
    cb[drag * 2] = p.x;
    cb[drag * 2 + 1] = p.y;
    draw();
    syncFields();
    playPreview();
  });
  cv.addEventListener('pointerup', (e) => {
    try { cv.releasePointerCapture(e.pointerId); } catch { }
  });

  /* campos numéricos */
  const fields = [0, 1, 2, 3].map((i) => h('input.num.ce-num', {
    type: 'number', min: 0, max: 1, step: 0.01,
    oninput: (e) => {
      cb[i] = clamp01(parseFloat(e.target.value) || 0);
      draw();
      playPreview();
    },
  }));
  const syncFields = () => fields.forEach((f, i) => { if (document.activeElement !== f) f.value = String(round(cb[i])); });
  const fieldWrap = h('div.ce-fields',
    h('span.ce-flabel', 'P1'), fields[0], fields[1],
    h('span.ce-flabel', 'P2'), fields[2], fields[3]);

  /* presets */
  const presets = h('div.ce-presets',
    [['Linear', 'linear'], ['Ease in', 'easeIn'], ['Ease out', 'easeOut'], ['Smooth', 'easeInOut']].map(([label, id]) =>
      h('button.tgl.ce-preset', {
        type: 'button',
        onclick: () => { cb = [...EASE_PRESETS[id]]; draw(); syncFields(); playPreview(); },
      }, label)));

  /* prévia animada */
  const dot = h('div.ce-dot');
  const preview = h('div.ce-preview', h('div.ce-track', dot));
  function playPreview() {
    dot.style.animation = 'none';
    void dot.offsetWidth;
    dot.style.animation = 'ce-slide 1.4s infinite alternate';
    dot.style.animationTimingFunction = css(cb);
  }

  body.append(cv, fieldWrap, presets, preview);
  box.append(body);
  box.append(h('footer.modal-foot',
    h('button.btn.ghost', { onclick: close }, 'Cancelar'),
    h('button.btn', {
      onclick: () => {
        snapshot();
        key.e = 'bezier';
        key.cb = cb.map((v) => Math.round(v * 1000) / 1000);
        touch('key');
        done?.();
        close();
      },
    }, 'Aplicar')));

  overlay.append(box);
  overlay.addEventListener('pointerdown', (e) => { if (e.target === overlay) close(); });
  document.body.append(overlay);

  draw();
  syncFields();
  playPreview();
}
