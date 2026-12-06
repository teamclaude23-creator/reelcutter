import { Input, Output, BlobSource, StreamTarget, Mp4OutputFormat, ALL_FORMATS, canEncodeAudio, canEncodeVideo, CanvasSource, AudioBufferSource, VideoSampleSink, AudioBufferSink } from 'mediabunny';

/* ============================== utils ============================== */
const $ = (s, r = document) => r.querySelector(s);
const uid = (p = '') => p + Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-5);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clone = o => JSON.parse(JSON.stringify(o));
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const isRTL = s => /[֐-ࣿיִ-ﻼ]/.test(s || '');
const icon = n => `<svg class="ic"><use href="#i-${n}"/></svg>`;
function fmt(t, dec = 1) {
  if (!isFinite(t) || t < 0) t = 0;
  const h = Math.floor(t / 3600), m = Math.floor(t % 3600 / 60), s = t % 60;
  const ss = s.toFixed(dec).padStart(dec ? 3 + dec : 2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}
const parseTime = str => { const p = String(str).trim().split(':').map(Number); return p.some(isNaN) ? NaN : p.reduce((a, v) => a * 60 + v, 0); };
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }
const COLORS = ['#00c2b8', '#e8a33d', '#8b5cf6', '#ec4899', '#3b82f6', '#22c55e', '#f43f5e', '#eab308'];
const TYPE_COLOR = { text: '#6d4fe0', image: '#2f6fd6', caption: '#c9861f', audio: '#1f9d55' };

/* ============================== storage ============================== */
const DB = (() => {
  let p;
  const open = () => p ||= new Promise((res, rej) => { const r = indexedDB.open('reelcutter', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => s.put(v, k)), del: k => tx('readwrite', s => s.delete(k)), keys: () => tx('readonly', s => s.getAllKeys()) };
})();
try { navigator.storage?.persist?.(); } catch { }

/* ============================== host bridge ============================== */
const Host = { kind: 'browser' };
async function initHost() {
  if (window.AndroidHost) {
    const A = window.AndroidHost; Host.kind = 'android';
    const b64 = u8 => new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result.slice(fr.result.indexOf(',') + 1)); fr.readAsDataURL(new Blob([u8])); });
    Host.openWriter = async name => { const id = A.open(name); if (!id || id.startsWith('ERR')) throw new Error(id || 'open failed'); return { write: async (pos, data) => { const r = A.write(id, pos, await b64(data)); if (r !== 'ok') throw new Error(r); }, close: async () => A.close(id) }; };
    Host.keepAwake = on => { try { A.keepAwake(!!on); } catch { } };
    Host.reveal = () => toast('الملفات في: Movies/ReelCutter');
    return;
  }
  try {
    const j = await (await fetch('/api/ping')).json();
    if (j.host === 'win') {
      Host.kind = 'win'; Host.outDir = j.outDir;
      Host.openWriter = async name => {
        const o = await (await fetch('/api/open?name=' + encodeURIComponent(name), { method: 'POST' })).json();
        if (o.error) throw new Error(o.error);
        return { write: async (pos, data) => { const r = await fetch(`/api/write?id=${o.id}&pos=${pos}`, { method: 'POST', body: data }); if (!r.ok) throw new Error(await r.text()); }, close: async () => { await fetch('/api/close?id=' + o.id, { method: 'POST' }); return o.path; } };
      };
      Host.reveal = () => fetch('/api/reveal', { method: 'POST' }); Host.keepAwake = () => { };
      return;
    }
  } catch { }
  Host.openWriter = async name => {
    const parts = []; let size = 0;
    return { write: async (pos, data) => { parts.push([pos, data.slice()]); size = Math.max(size, pos + data.length); }, close: async () => { const buf = new Uint8Array(size); for (const [p, d] of parts) buf.set(d, p); const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([buf], { type: 'video/mp4' })); a.download = name; a.click(); return name; } };
  };
  Host.keepAwake = () => { }; Host.reveal = () => { };
}

/* ============================== state & model ============================== */
const S = {
  fonts: [], fontByFile: {}, project: null, file: null, transcript: null, reelId: null, sel: null, templates: [],
  settings: { res: 1080, fps: 0, quality: 'high', defaultTpl: null, asrQuality: null, asrLang: 'arabic' },
  mark: { in: null, out: null }, mode: 'episode', lib: 'reels', exporting: false, magnet: true,
  tlEp: { pps: 1, sx: 0, sy: 0 }, tlRl: { pps: 40, sx: 0, sy: 0 }, T: 0,
};
const vid = $('#vid'), stage = $('#stage'), sctx = stage.getContext('2d');
const curReel = () => S.project?.reels.find(r => r.id === S.reelId) || null;
const srcDur = () => S.project?.source?.duration || vid.duration || 0;
const ASPECTS = { '9:16': [9, 16], '16:9': [16, 9], '1:1': [1, 1], '4:5': [4, 5], '5:4': [5, 4], '3:4': [3, 4], '4:3': [4, 3], '2:3': [2, 3], '3:2': [3, 2], '21:9': [21, 9], '2.35:1': [2.35, 1], 'orig': null };
const ASPECT_LABEL = a => a === 'orig' ? 'الأصلي' : a;
function aspectWH(aspect) { if (aspect === 'orig') { const s = S.project?.source; return s?.width && s?.height ? [s.width, s.height] : [16, 9]; } return ASPECTS[aspect] || [9, 16]; }
function outDims(aspect, short) { const [a, b] = aspectWH(aspect); let W, H; if (a <= b) { W = short; H = short * b / a; } else { H = short; W = short * a / b; } const k = Math.min(1, 4096 / Math.max(W, H)); W *= k; H *= k; return { W: Math.round(W / 2) * 2, H: Math.round(H / 2) * 2 }; }

const reelDur = r => r.clips.reduce((a, c) => a + (c.out - c.in), 0);
function clipStarts(r) { const a = []; let t = 0; for (const c of r.clips) { a.push(t); t += c.out - c.in; } return a; }
function tlToSrc(r, T) {
  const st = clipStarts(r);
  for (let i = 0; i < r.clips.length; i++) { const c = r.clips[i], d = c.out - c.in; if (T < st[i] + d || i === r.clips.length - 1) return { i, src: c.in + clamp(T - st[i], 0, d), clip: c, start: st[i] }; }
  return null;
}
function srcToTl(r, s, st = clipStarts(r)) { for (let i = 0; i < r.clips.length; i++) { const c = r.clips[i]; if (s >= c.in - 1e-3 && s < c.out) return st[i] + (s - c.in); } return null; }
const itemStart = it => it.full ? 0 : it.start;
const itemEnd = (it, r) => it.full ? reelDur(r) : it.start + it.dur;
const capTrack = r => r.tracks.find(t => t.kind === 'caption');

const DEF_CAP = { font: null, size: 0.072, color: '#ffffff', hl: '#ffd400', hlOn: true, stroke: '#000000', strokeW: 0.16, bold: true, shadow: true, bgOn: false, bgColor: '#000000', bgAlpha: 0.55, y: 0.72, maxW: 0.86, wpc: 4, anim: 'pop' };
function newReel(start, end) {
  const prev = S.project.reels[S.project.reels.length - 1];
  const r = {
    id: uid('r'), name: 'ريل ' + (S.project.reels.length + 1), include: true,
    aspect: prev?.aspect || '9:16', fit: prev?.fit || 'cover', bg: prev?.bg || 'blur', bgColor: prev?.bgColor || '#000000',
    zoom: prev?.zoom || 1, panX: prev?.panX || 0, panY: prev?.panY || 0, volume: 1, fadeIn: 0, fadeOut: 0, fadeVideo: true,
    adj: { b: 0, c: 0, s: 0 }, clips: [{ id: uid('c'), in: start, out: end, vol: 1 }], tracks: [],
    capStyle: clone(prev?.capStyle || { ...DEF_CAP, font: S.fonts[0]?.v[0].f || null }), tplId: null,
  };
  const tpl = S.templates.find(t => t.id === S.settings.defaultTpl);
  if (tpl) applyTemplate(r, tpl);
  if (S.transcript?.words.length && coveredByTranscript(r)) buildCaptions(r);
  return r;
}
function migrateProject(p) {
  for (const r of p.reels) {
    if (!r.clips) { r.clips = [{ id: uid('c'), in: r.start, out: r.end, vol: 1 }]; delete r.start; delete r.end; }
    if (!r.tracks) {
      r.tracks = [];
      if (r.layers?.length) r.tracks.push({ id: uid('t'), kind: 'overlay', items: r.layers.map(L => ({ ...L, full: L.end == null, start: L.start || 0, dur: L.end == null ? 0 : L.end - (L.start || 0) })) });
      delete r.layers;
    }
    r.capStyle ||= { ...DEF_CAP, font: S.fonts[0]?.v[0].f || null };
    r.adj ||= { b: 0, c: 0, s: 0 };
  }
  return p;
}

/* ============================== undo ============================== */
const undoStack = [], redoStack = [];
let lastSnap = 0;
function snapshot(force) {
  const r = curReel(); if (!r) return;
  const now = Date.now(); if (!force && now - lastSnap < 700) { lastSnap = now; return; }
  lastSnap = now; undoStack.push({ id: r.id, json: JSON.stringify(r) }); if (undoStack.length > 80) undoStack.shift(); redoStack.length = 0;
}
function undoRedo(from, to) {
  const s = from.pop(); if (!s) return;
  const i = S.project.reels.findIndex(r => r.id === s.id); if (i < 0) return;
  to.push({ id: s.id, json: JSON.stringify(S.project.reels[i]) });
  S.project.reels[i] = JSON.parse(s.json); S.reelId = s.id; S.sel = null; lastSnap = 0;
  save(); refreshAll();
}

/* ============================== fonts & images ============================== */
const fontLoaded = new Map();
const fontFamily = file => 'rcf_' + String(file).replace(/\W/g, '_');
function ensureFont(file) {
  if (!file) return Promise.resolve();
  if (fontLoaded.has(file)) return fontLoaded.get(file);
  const ff = new FontFace(fontFamily(file), `url(fonts/${file})`);
  const p = ff.load().then(f => { document.fonts.add(f); requestDraw(); }).catch(e => console.warn('font', file, e));
  fontLoaded.set(file, p); return p;
}
const fontLabel = file => { const f = S.fontByFile[file]; return f ? (f.fam.ar || f.fam.name) + (f.fam.v.length > 1 ? ' · ' + f.v.s : '') : 'الخط الافتراضي'; };
const fontCss = (file, px, bold) => `${bold ? '700 ' : ''}${px}px "${file ? fontFamily(file) : 'x'}", "Segoe UI", Tahoma, Arial, sans-serif`;
const imgCache = new Map();
function getImg(id) {
  if (!id) return null; const c = imgCache.get(id); if (c?.bmp) return c.bmp;
  if (!c) { const e = { bmp: null }; imgCache.set(id, e); e.p = DB.get('asset:' + id).then(async url => { if (!url) return; const im = new Image(); im.src = url; await im.decode(); e.bmp = im; requestDraw(); }); }
  return null;
}
async function ensureImg(id) { getImg(id); await imgCache.get(id)?.p; }
async function addImageAsset(file) {
  const url = URL.createObjectURL(file); const im = new Image(); im.src = url; await im.decode();
  const k = Math.min(1, 1400 / Math.max(im.naturalWidth, im.naturalHeight));
  const c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k);
  c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  const id = uid('a'); const data = c.toDataURL('image/png'); await DB.set('asset:' + id, data);
  S.project.media ||= []; S.project.media.push({ id, kind: 'image', name: file.name, ratio: c.height / c.width }); save();
  return { id, ratio: c.height / c.width };
}
async function addAudioAsset(file) {
  const id = uid('a'); await DB.set('blob:' + id, file);
  const dur = await new Promise(res => { const a = new Audio(); a.preload = 'metadata'; a.src = URL.createObjectURL(file); a.onloadedmetadata = () => res(a.duration); a.onerror = () => res(0); });
  S.project.media ||= []; S.project.media.push({ id, kind: 'audio', name: file.name, dur }); save();
  return { id, dur, name: file.name };
}
const audioEls = new Map();
async function audioEl(id) {
  if (audioEls.has(id)) return audioEls.get(id);
  const blob = await DB.get('blob:' + id); if (!blob) return null;
  const a = new Audio(URL.createObjectURL(blob)); a.preload = 'auto'; audioEls.set(id, a); return a;
}

/* ============================== rendering ============================== */
const bgA = document.createElement('canvas'), bgB = document.createElement('canvas');
function geom(reel, W, H, sw, sh) {
  const base = reel.fit === 'contain' ? Math.min(W / sw, H / sh) : Math.max(W / sw, H / sh);
  const s = base * reel.zoom, dw = sw * s, dh = sh * s;
  return { dx: (W - dw) / 2 + reel.panX * W, dy: (H - dh) / 2 + reel.panY * H, dw, dh };
}
const adjFilter = a => (!a || (!a.b && !a.c && !a.s)) ? 'none' : `brightness(${1 + a.b}) contrast(${1 + a.c}) saturate(${1 + a.s})`;
function wrapWords(ctx, words, maxW) {
  const sp = ctx.measureText(' ').width, lines = []; let line = [], w = 0;
  for (const wd of words) { const ww = ctx.measureText(wd.t).width; if (line.length && w + sp + ww > maxW) { lines.push({ words: line, w }); line = []; w = 0; } w += (line.length ? sp : 0) + ww; line.push({ ...wd, ww }); }
  if (line.length) lines.push({ words: line, w });
  return { lines, sp };
}
function wrapLines(ctx, text, maxW) {
  const out = [];
  for (const para of String(text).split('\n')) { const { lines } = wrapWords(ctx, para.split(/\s+/).filter(Boolean).map(t => ({ t })), maxW); if (!lines.length) out.push(''); else for (const l of lines) out.push(l.words.map(w => w.t).join(' ')); }
  return out;
}
function animK(it, tRel) { if (!it.anim || it.anim === 'none') return { a: 1, s: 1 }; const k = clamp(tRel / 0.18, 0, 1), e = 1 - Math.pow(1 - k, 3); return it.anim === 'fade' ? { a: e, s: 1 } : { a: Math.min(1, k * 2), s: 0.82 + 0.18 * e }; }
function drawText(ctx, L, W, H, tRel, boxes) {
  const U = Math.min(W, H), cx = L.x * W, cy = L.y * H, px = Math.max(1, L.size * U);
  if (L.font) ensureFont(L.font);
  ctx.save(); const an = animK(L, tRel); ctx.globalAlpha = (L.opacity ?? 1) * an.a;
  if (an.s !== 1) { ctx.translate(cx, cy); ctx.scale(an.s, an.s); ctx.translate(-cx, -cy); }
  ctx.font = fontCss(L.font, px, L.bold); ctx.direction = isRTL(L.text) ? 'rtl' : 'ltr';
  const lines = wrapLines(ctx, L.text || ' ', L.maxW * W), lh = px * 1.35;
  const bw = Math.max(1, ...lines.map(s => ctx.measureText(s).width)), bh = lines.length * lh, top = cy - bh / 2, pad = px * 0.35;
  if (L.bgOn) { ctx.save(); ctx.fillStyle = L.bgColor; ctx.globalAlpha *= L.bgAlpha ?? 0.6; ctx.beginPath(); ctx.roundRect(cx - bw / 2 - pad, top - pad * 0.6, bw + pad * 2, bh + pad * 1.2, pad * 0.7); ctx.fill(); ctx.restore(); }
  const align = L.align || 'center', ax = align === 'center' ? cx : align === 'right' ? cx + bw / 2 : cx - bw / 2;
  ctx.textAlign = align; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round';
  lines.forEach((s, i) => {
    const y = top + lh * (i + 0.5);
    if (L.shadow) { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = px * 0.18; ctx.shadowOffsetY = px * 0.05; }
    if (L.strokeW > 0) { ctx.lineWidth = L.strokeW * px; ctx.strokeStyle = L.stroke; ctx.strokeText(s, ax, y); ctx.shadowColor = 'transparent'; }
    ctx.fillStyle = L.color; ctx.fillText(s, ax, y); ctx.shadowColor = 'transparent';
  });
  ctx.restore();
  boxes && boxes.push({ id: L.id, x: cx - bw / 2 - pad, y: top - pad, w: bw + 2 * pad, h: bh + 2 * pad });
}
function drawImageItem(ctx, L, W, H, tRel, boxes) {
  const U = Math.min(W, H), cx = L.x * W, cy = L.y * H, im = getImg(L.asset), w = L.w * U, h = w * (L.ratio || 1);
  ctx.save(); const an = animK(L, tRel); ctx.globalAlpha = (L.opacity ?? 1) * an.a;
  if (im) ctx.drawImage(im, cx - w / 2 * an.s, cy - h / 2 * an.s, w * an.s, h * an.s);
  ctx.restore(); boxes && boxes.push({ id: L.id, x: cx - w / 2, y: cy - h / 2, w, h });
}
function drawCaption(ctx, cap, st, T, W, H, boxes) {
  const U = Math.min(W, H), px = Math.max(1, st.size * U), cx = 0.5 * W, cy = st.y * H;
  if (st.font) ensureFont(st.font);
  ctx.save(); ctx.font = fontCss(st.font, px, st.bold);
  const words = cap.edited || !cap.words?.length ? cap.text.split(/\s+/).filter(Boolean).map(t => ({ t })) : cap.words;
  const rtl = isRTL(cap.text); ctx.direction = 'ltr';
  const { lines, sp } = wrapWords(ctx, words, st.maxW * W), lh = px * 1.3, bh = lines.length * lh, top = cy - bh / 2;
  const an = animK({ anim: st.anim }, T - cap.start); ctx.globalAlpha = an.a;
  if (an.s !== 1) { ctx.translate(cx, cy); ctx.scale(an.s, an.s); ctx.translate(-cx, -cy); }
  const bw = Math.max(...lines.map(l => l.w)), pad = px * 0.3;
  if (st.bgOn) { ctx.save(); ctx.fillStyle = st.bgColor; ctx.globalAlpha *= st.bgAlpha; ctx.beginPath(); ctx.roundRect(cx - bw / 2 - pad, top - pad * 0.5, bw + 2 * pad, bh + pad, pad * 0.6); ctx.fill(); ctx.restore(); }
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.lineJoin = 'round';
  const active = w => st.hlOn && w.ts != null && T >= w.ts && T < w.te + 0.02;
  lines.forEach((ln, li) => {
    const y = top + lh * (li + 0.5); const ordered = rtl ? [...ln.words].reverse() : ln.words;
    let x = cx - ln.w / 2;
    const pos = ordered.map(w => { const p = x; x += w.ww + sp; return p; });
    if (st.strokeW > 0) { ctx.lineWidth = st.strokeW * px; ctx.strokeStyle = st.stroke; if (st.shadow) { ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = px * 0.16; ctx.shadowOffsetY = px * 0.05; } ordered.forEach((w, i) => ctx.strokeText(w.t, pos[i], y)); ctx.shadowColor = 'transparent'; }
    else if (st.shadow) { ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = px * 0.18; }
    ordered.forEach((w, i) => { ctx.fillStyle = active(w) ? st.hl : st.color; ctx.fillText(w.t, pos[i], y); });
    ctx.shadowColor = 'transparent';
  });
  ctx.restore();
  boxes && boxes.push({ id: 'caps', x: cx - bw / 2 - pad, y: top - pad, w: bw + 2 * pad, h: bh + 2 * pad });
}
function drawOverlays(ctx, reel, T, W, H, boxes) {
  const dur = reelDur(reel);
  for (const tr of reel.tracks) {
    if (tr.hidden || tr.kind === 'audio') continue;
    if (tr.kind === 'caption') { const cap = tr.items.find(c => T >= c.start && T < c.start + c.dur); if (cap) drawCaption(ctx, cap, reel.capStyle, T, W, H, boxes); continue; }
    for (const it of tr.items) {
      const s = itemStart(it), e = it.full ? dur + 1 : it.start + it.dur; if (T < s || T >= e) continue;
      if (it.type === 'image') drawImageItem(ctx, it, W, H, T - s, boxes); else drawText(ctx, it, W, H, T - s, boxes);
    }
  }
}
function renderReel(ctx, W, H, drawSrc, sw, sh, reel, T, boxes) {
  const dur = reelDur(reel), g = geom(reel, W, H, sw, sh);
  const covers = g.dx <= 0.5 && g.dy <= 0.5 && g.dx + g.dw >= W - 0.5 && g.dy + g.dh >= H - 0.5;
  ctx.save(); ctx.filter = 'none'; ctx.globalAlpha = 1;
  ctx.fillStyle = reel.bg === 'color' ? reel.bgColor : '#000'; ctx.fillRect(0, 0, W, H);
  if (!covers && reel.bg === 'blur' && sw && sh) {
    const bw = Math.max(24, Math.round(W / 10)), bh = Math.max(24, Math.round(H / 10));
    if (bgA.width !== bw || bgA.height !== bh) { bgA.width = bgB.width = bw; bgA.height = bgB.height = bh; }
    const a = bgA.getContext('2d'), b = bgB.getContext('2d'), cs = Math.max(bw / sw, bh / sh);
    drawSrc(a, (bw - sw * cs) / 2, (bh - sh * cs) / 2, sw * cs, sh * cs);
    b.filter = `blur(${Math.max(1.5, bw / 28)}px) brightness(0.7)`; b.clearRect(0, 0, bw, bh); b.drawImage(bgA, 0, 0); b.filter = 'none';
    ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bgB, -W * 0.08, -H * 0.08, W * 1.16, H * 1.16);
  }
  ctx.filter = adjFilter(reel.adj); if (sw && sh) drawSrc(ctx, g.dx, g.dy, g.dw, g.dh); ctx.filter = 'none';
  drawOverlays(ctx, reel, T, W, H, boxes);
  if (reel.fadeVideo !== false) {
    let a = 0; if (reel.fadeIn > 0 && T < reel.fadeIn) a = 1 - T / reel.fadeIn; if (reel.fadeOut > 0 && T > dur - reel.fadeOut) a = Math.max(a, 1 - (dur - T) / reel.fadeOut);
    if (a > 0) { ctx.globalAlpha = clamp(a, 0, 1); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H); }
  }
  ctx.restore();
}

/* ============================== playback ============================== */
let drawQueued = false, boxes = [], guides = null;
function requestDraw() { if (!drawQueued) { drawQueued = true; requestAnimationFrame(frame); } }
function setT(T, seekVideo = true) {
  const r = curReel();
  if (S.mode === 'reel' && r) {
    S.T = clamp(T, 0, reelDur(r));
    if (seekVideo) { const m = tlToSrc(r, S.T); if (m && Math.abs(vid.currentTime - m.src) > 0.04) vid.currentTime = m.src; vid.volume = clamp((m?.clip.vol ?? 1) * r.volume, 0, 1); syncAudio(true); }
  } else { S.T = clamp(T, 0, srcDur()); if (seekVideo) vid.currentTime = S.T; }
  requestDraw();
}
function playing() { return !vid.paused; }
function togglePlay() {
  if (!S.file) return;
  if (playing()) { vid.pause(); syncAudio(true); requestDraw(); return; }
  const r = curReel();
  if (S.mode === 'reel' && r && S.T >= reelDur(r) - 0.05) setT(0);
  vid.play().catch(() => { }); syncAudio(true);
}
function tickPlayback() {
  const r = curReel();
  if (S.mode !== 'reel' || !r) { S.T = vid.currentTime; return; }
  const st = clipStarts(r); const m = tlToSrc(r, S.T); if (!m) return;
  const c = m.clip, i = m.i;
  if (vid.currentTime >= c.out - 0.02 || vid.currentTime < c.in - 0.5) {
    if (i + 1 < r.clips.length) { const n = r.clips[i + 1]; vid.currentTime = n.in; S.T = st[i + 1]; vid.volume = clamp(n.vol * r.volume, 0, 1); }
    else { vid.pause(); S.T = reelDur(r); }
  } else S.T = st[i] + (vid.currentTime - c.in);
  syncAudio(false);
}
async function syncAudio(force) {
  const r = curReel(); const on = playing() && S.mode === 'reel' && r;
  const want = new Set();
  if (r) for (const tr of r.tracks) if (tr.kind === 'audio' && !tr.hidden) for (const it of tr.items) {
    const a = await audioEl(it.asset); if (!a) continue;
    if (on && S.T >= it.start && S.T < it.start + it.dur) {
      want.add(it.asset); const target = it.offset + (S.T - it.start);
      a.volume = clamp(it.vol ?? 1, 0, 1);
      if (force || Math.abs(a.currentTime - target) > 0.25) a.currentTime = target;
      if (a.paused) a.play().catch(() => { });
    }
  }
  for (const [id, a] of audioEls) if (!want.has(id) && !a.paused) a.pause();
}
function frame() {
  drawQueued = false;
  if (playing()) tickPlayback();
  drawStage(); drawTimeline(); updateTime();
  if (playing()) requestDraw();
}
['seeked', 'loadeddata', 'pause', 'play'].forEach(e => vid.addEventListener(e, requestDraw));
function sizeStage() {
  const wrap = $('#stageWrap'), r = curReel();
  const [a, b] = S.mode === 'reel' && r ? aspectWH(r.aspect) : [16, 9];
  const aw = wrap.clientWidth - 24, ah = wrap.clientHeight - 24;
  let w = aw, h = aw * b / a; if (h > ah) { h = ah; w = ah * a / b; }
  w = Math.max(40, Math.floor(w)); h = Math.max(40, Math.floor(h));
  stage.style.width = w + 'px'; stage.style.height = h + 'px';
  const dpr = Math.min(2, devicePixelRatio || 1), cw = Math.round(w * dpr), ch = Math.round(h * dpr);
  if (stage.width !== cw || stage.height !== ch) { stage.width = cw; stage.height = ch; }
  $('#aspectLbl').textContent = S.mode === 'reel' && r ? ASPECT_LABEL(r.aspect) : '';
  requestDraw();
}
const drawVid = (c, dx, dy, dw, dh) => { if (vid.readyState >= 2) c.drawImage(vid, dx, dy, dw, dh); };
function drawStage() {
  const W = stage.width, H = stage.height, r = curReel(), sw = vid.videoWidth, sh = vid.videoHeight;
  sctx.setTransform(1, 0, 0, 1, 0, 0);
  if (S.mode !== 'reel' || !r) { sctx.fillStyle = '#000'; sctx.fillRect(0, 0, W, H); if (sw) { const s = Math.min(W / sw, H / sh); drawVid(sctx, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s); } return; }
  boxes = []; renderReel(sctx, W, H, drawVid, sw, sh, r, S.T, boxes);
  const selId = S.sel?.kind === 'item' ? (S.sel.trackKind === 'caption' ? 'caps' : S.sel.id) : null;
  const b = boxes.find(x => x.id === selId);
  if (b) { sctx.save(); sctx.strokeStyle = '#00c2b8'; sctx.lineWidth = 1.5; sctx.setLineDash([5, 4]); sctx.strokeRect(b.x, b.y, b.w, b.h); sctx.restore(); }
  if (guides) { sctx.save(); sctx.strokeStyle = '#ec4899'; sctx.lineWidth = 1; if (guides.v) { sctx.beginPath(); sctx.moveTo(W / 2, 0); sctx.lineTo(W / 2, H); sctx.stroke(); } if (guides.h) { sctx.beginPath(); sctx.moveTo(0, H / 2); sctx.lineTo(W, H / 2); sctx.stroke(); } sctx.restore(); }
}
function updateTime() {
  const r = curReel();
  $('#timeLbl').textContent = S.mode === 'reel' && r ? `${fmt(S.T, 2)} / ${fmt(reelDur(r), 2)}` : `${fmt(S.T, 2)} / ${fmt(srcDur(), 0)}`;
  $('#btnPlay').innerHTML = icon(playing() ? 'pause' : 'play');
}
window.addEventListener('resize', () => { sizeStage(); sizeTimeline(); });

// stage interaction
let sdrag = null;
function findItem(r, id) { for (const tr of r.tracks) { const it = tr.items.find(x => x.id === id); if (it) return { tr, it }; } return null; }
stage.addEventListener('pointerdown', e => {
  const r = curReel(); if (S.mode !== 'reel' || !r) return;
  const rect = stage.getBoundingClientRect(), k = stage.width / rect.width, x = (e.clientX - rect.left) * k, y = (e.clientY - rect.top) * k;
  const hit = [...boxes].reverse().find(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  stage.setPointerCapture(e.pointerId); snapshot(true);
  if (hit && hit.id === 'caps') { const ct = capTrack(r); const cap = ct.items.find(c => S.T >= c.start && S.T < c.start + c.dur); S.sel = { kind: 'item', id: cap?.id, trackId: ct.id, trackKind: 'caption' }; sdrag = { kind: 'cap', y0: y, cy: r.capStyle.y }; renderProps(); }
  else if (hit) { const f = findItem(r, hit.id); S.sel = { kind: 'item', id: hit.id, trackId: f.tr.id, trackKind: f.tr.kind }; sdrag = { kind: 'item', it: f.it, x0: x, y0: y, lx: f.it.x, ly: f.it.y }; renderProps(); }
  else { sdrag = { kind: 'pan', x0: x, y0: y, px: r.panX, py: r.panY }; }
  requestDraw();
});
stage.addEventListener('pointermove', e => {
  if (!sdrag) return; const r = curReel();
  const rect = stage.getBoundingClientRect(), k = stage.width / rect.width, x = (e.clientX - rect.left) * k, y = (e.clientY - rect.top) * k;
  const dx = (x - (sdrag.x0 ?? x)) / stage.width, dy = (y - sdrag.y0) / stage.height;
  if (sdrag.kind === 'item') { let nx = sdrag.lx + dx, ny = sdrag.ly + dy; guides = { v: Math.abs(nx - 0.5) < 0.012, h: Math.abs(ny - 0.5) < 0.012 }; if (guides.v) nx = 0.5; if (guides.h) ny = 0.5; sdrag.it.x = clamp(nx, -0.2, 1.2); sdrag.it.y = clamp(ny, -0.2, 1.2); }
  else if (sdrag.kind === 'cap') r.capStyle.y = clamp(sdrag.cy + dy, 0.05, 0.95);
  else { r.panX = sdrag.px + dx; r.panY = sdrag.py + dy; }
  requestDraw();
});
const endSDrag = () => { if (sdrag) { sdrag = null; guides = null; save(); renderProps(); requestDraw(); } };
stage.addEventListener('pointerup', endSDrag); stage.addEventListener('pointercancel', endSDrag);
stage.addEventListener('wheel', e => { const r = curReel(); if (S.mode !== 'reel' || !r) return; e.preventDefault(); snapshot(); r.zoom = clamp(r.zoom * (e.deltaY < 0 ? 1.04 : 0.96), 0.3, 6); requestDraw(); save(); if (!S.sel) renderProps(); }, { passive: false });

/* ============================== timeline ============================== */
const tl = $('#timeline'), tctx = tl.getContext('2d');
const HEAD = 76, RULER = 24, ROW = 32, MAIN = 54, GAP = 4;
let DPR = 1;
function sizeTimeline() { DPR = Math.min(2, devicePixelRatio || 1); tl.width = Math.round(tl.clientWidth * DPR); tl.height = Math.round(tl.clientHeight * DPR); requestDraw(); }
const V = () => S.mode === 'reel' ? S.tlRl : S.tlEp;
const tlTotal = () => { const r = curReel(); return S.mode === 'reel' && r ? reelDur(r) : srcDur(); };
const xOf = t => HEAD + (t - V().sx) * V().pps;           // CSS px
const tOf = x => V().sx + (x - HEAD) / V().pps;
function fitPps() { return Math.max(0.01, (tl.clientWidth - HEAD - 30) / Math.max(1, tlTotal())); }
function setZoomFromSlider() { const v = +$('#tlZoom').value / 1000, mn = fitPps(), mx = 300; const old = V().pps; V().pps = mn * Math.pow(mx / mn, v); const at = S.T; V().sx = Math.max(0, at - (at - V().sx) * old / V().pps); requestDraw(); }
function syncSlider() { const mn = fitPps(), mx = 300; $('#tlZoom').value = Math.round(clamp(Math.log(V().pps / mn) / Math.log(mx / mn), 0, 1) * 1000); }
function fitTimeline() { V().pps = fitPps(); V().sx = 0; syncSlider(); requestDraw(); }
$('#tlZoom').oninput = setZoomFromSlider; $('#tlFit').onclick = fitTimeline;
function rows() {
  const r = curReel(); const out = []; let y = RULER + 6 - V().sy;
  if (S.mode !== 'reel' || !r) { out.push({ kind: 'reels', y, h: MAIN }); return out; }
  const ov = r.tracks.filter(t => t.kind !== 'audio').slice().reverse(), au = r.tracks.filter(t => t.kind === 'audio');
  for (const t of ov) { out.push({ kind: 'track', track: t, y, h: ROW }); y += ROW + GAP; }
  out.push({ kind: 'main', y, h: MAIN }); y += MAIN + GAP;
  for (const t of au) { out.push({ kind: 'track', track: t, y, h: ROW }); y += ROW + GAP; }
  return out;
}
function rr(c, x, y, w, h, rad) { c.beginPath(); c.roundRect(x, y, Math.max(1, w), h, Math.min(rad, w / 2)); }
function drawTimeline() {
  const c = tctx, W = tl.clientWidth, H = tl.clientHeight;
  c.setTransform(DPR, 0, 0, DPR, 0, 0); c.clearRect(0, 0, W, H); c.fillStyle = '#16171b'; c.fillRect(0, 0, W, H);
  if (!S.project) return;
  const v = V(), total = tlTotal();
  if (playing() && !tlDrag) { const px = xOf(S.T); if (px > W - 40 || px < HEAD) { v.sx = Math.max(0, S.T - (W - HEAD) * 0.15 / v.pps); } }
  // ruler
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  const step = steps.find(s => s * v.pps > 70) || 7200;
  c.font = '10px Consolas, monospace'; c.textBaseline = 'top'; c.textAlign = 'left'; c.direction = 'ltr';
  for (let t = Math.floor(v.sx / step) * step; xOf(t) < W; t += step) {
    if (t < 0) continue; const x = xOf(t); if (x < HEAD) continue;
    c.fillStyle = '#3a3e47'; c.fillRect(x, 0, 1, RULER); c.fillStyle = '#7d8290'; c.fillText(fmt(t, step < 1 ? 2 : 0), x + 3, 4);
    for (let k = 1; k < 5; k++) { const xx = x + k * step * v.pps / 5; if (xx < W) { c.fillStyle = '#2c2f37'; c.fillRect(xx, RULER - 6, 1, 6); } }
  }
  c.fillStyle = '#2b2e36'; c.fillRect(0, RULER, W, 1);
  c.save(); c.beginPath(); c.rect(0, RULER + 1, W, H - RULER); c.clip();
  const r = curReel();
  for (const row of rows()) {
    c.fillStyle = '#1a1b20'; c.fillRect(HEAD, row.y, W - HEAD, row.h);
    if (row.kind === 'reels') {
      S.project.reels.forEach((q, i) => {
        const a = q.clips[0].in, b = q.clips[q.clips.length - 1].out, x0 = xOf(a), x1 = xOf(b); if (x1 < HEAD || x0 > W) return;
        const sel = q.id === S.reelId; c.fillStyle = COLORS[i % COLORS.length] + (sel ? 'ee' : '77'); rr(c, x0, row.y + 4, x1 - x0, row.h - 8, 5); c.fill();
        if (sel) { c.strokeStyle = '#fff'; c.lineWidth = 1.5; c.stroke(); }
        if (x1 - x0 > 34) { c.save(); c.clip(); c.fillStyle = '#0b0c0f'; c.font = '600 12px Segoe UI, Tahoma, sans-serif'; c.textAlign = 'left'; c.textBaseline = 'middle'; c.direction = 'rtl'; c.fillText(q.name, x0 + 8, row.y + row.h / 2); c.restore(); }
      });
      if (S.mark.in != null || S.mark.out != null) {
        const a = S.mark.in ?? S.T, b = S.mark.out ?? S.T;
        c.fillStyle = 'rgba(234,179,8,.18)'; c.fillRect(xOf(Math.min(a, b)), RULER + 1, Math.abs(xOf(b) - xOf(a)), H);
        c.fillStyle = '#eab308'; if (S.mark.in != null) c.fillRect(xOf(S.mark.in) - 1, RULER + 1, 2, H); if (S.mark.out != null) c.fillRect(xOf(S.mark.out) - 1, RULER + 1, 2, H);
      }
    } else if (row.kind === 'main') {
      const st = clipStarts(r);
      r.clips.forEach((cl, i) => {
        const x0 = xOf(st[i]), x1 = xOf(st[i] + cl.out - cl.in); if (x1 < HEAD || x0 > W) return;
        const sel = S.sel?.kind === 'clip' && S.sel.id === cl.id;
        const g = c.createLinearGradient(0, row.y, 0, row.y + row.h); g.addColorStop(0, '#11635d'); g.addColorStop(1, '#0c4743');
        c.fillStyle = g; rr(c, x0 + 1, row.y, x1 - x0 - 2, row.h, 5); c.fill();
        c.strokeStyle = sel ? '#ffffff' : '#1d8a82'; c.lineWidth = sel ? 2 : 1; c.stroke();
        c.save(); c.clip(); c.direction = 'ltr'; c.fillStyle = '#d7fffb'; c.font = '11px Consolas, monospace'; c.textBaseline = 'top'; c.textAlign = 'left';
        c.fillText(`${fmt(cl.in, 1)} → ${fmt(cl.out, 1)}`, x0 + 7, row.y + 6);
        if (cl.vol !== 1) c.fillText(`${Math.round(cl.vol * 100)}%`, x0 + 7, row.y + row.h - 17);
        // pseudo-waveform
        c.fillStyle = 'rgba(255,255,255,.13)'; for (let x = Math.max(x0 + 4, HEAD); x < Math.min(x1 - 4, W); x += 3) { const n = Math.abs(Math.sin((x - x0) * 0.37 + cl.in) * Math.sin((x - x0) * 0.071)); const hh = 4 + n * 16; c.fillRect(x, row.y + row.h - 6 - hh, 2, hh); }
        c.restore();
        if (sel) { c.fillStyle = '#fff'; c.fillRect(x0 + 1, row.y + 8, 3, row.h - 16); c.fillRect(x1 - 4, row.y + 8, 3, row.h - 16); }
      });
    } else {
      const t = row.track;
      for (const it of t.items) {
        const x0 = xOf(itemStart(it)), x1 = xOf(itemEnd(it, r)); if (x1 < HEAD || x0 > W) continue;
        const sel = S.sel?.kind === 'item' && S.sel.id === it.id;
        c.fillStyle = TYPE_COLOR[it.type] || '#555'; c.globalAlpha = t.hidden ? 0.35 : 1; rr(c, x0 + 0.5, row.y + 1, x1 - x0 - 1, row.h - 2, 4); c.fill(); c.globalAlpha = 1;
        if (sel) { c.strokeStyle = '#fff'; c.lineWidth = 2; c.stroke(); }
        if (x1 - x0 > 16) { c.save(); c.clip(); c.fillStyle = '#fff'; c.font = '11px Segoe UI, Tahoma, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'left'; const lab = it.type === 'image' ? 'صورة' : it.type === 'audio' ? (it.name || 'صوت') : (it.text || '').replace(/\n/g, ' '); c.direction = isRTL(lab) ? 'rtl' : 'ltr'; c.fillText(lab, x0 + 6, row.y + row.h / 2); c.restore(); }
        if (sel && it.type !== 'caption') { c.fillStyle = '#fff'; c.fillRect(x0 + 1, row.y + 6, 3, row.h - 12); c.fillRect(x1 - 4, row.y + 6, 3, row.h - 12); }
      }
    }
  }
  // headers
  c.fillStyle = '#16171b'; c.fillRect(0, RULER + 1, HEAD, H);
  for (const row of rows()) {
    c.fillStyle = '#1f2126'; c.fillRect(4, row.y, HEAD - 10, row.h);
    c.fillStyle = '#9aa0ad'; c.font = '11px Segoe UI, Tahoma, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'center'; c.direction = 'rtl';
    const lab = row.kind === 'reels' ? 'الريلز' : row.kind === 'main' ? 'الفيديو' : row.track.kind === 'caption' ? 'ترجمة' : row.track.kind === 'audio' ? 'صوت' : row.track.tpl ? 'قالب' : 'طبقة';
    c.fillText(lab + (row.track?.hidden ? ' (مخفي)' : ''), HEAD / 2 - 3, row.y + row.h / 2);
  }
  c.restore();
  if (r && S.mode === 'reel') { const xe = xOf(total); if (xe > HEAD && xe < W) { c.fillStyle = 'rgba(0,0,0,.35)'; c.fillRect(xe, RULER + 1, W - xe, H); } }
  if (snapLine != null) { c.fillStyle = '#facc15'; c.fillRect(xOf(snapLine), RULER, 1, H); }
  const px = xOf(S.T); if (px >= HEAD - 1) { c.fillStyle = '#ffffff'; c.fillRect(px - 0.5, 4, 1.5, H); c.beginPath(); c.moveTo(px - 6, 2); c.lineTo(px + 6, 2); c.lineTo(px + 6, 10); c.lineTo(px, 16); c.lineTo(px - 6, 10); c.fill(); }
}
let tlDrag = null, snapLine = null;
function snapPoints(exclude) {
  const r = curReel(), pts = [0, S.T]; if (!r) return pts;
  pts.push(reelDur(r)); let t = 0; for (const c of r.clips) { t += c.out - c.in; pts.push(t); }
  for (const tr of r.tracks) for (const it of tr.items) if (it !== exclude) { pts.push(itemStart(it), itemEnd(it, r)); }
  return pts;
}
function snap(t, exclude, skipPlayhead) {
  snapLine = null; if (!S.magnet) return t; const th = 8 / V().pps; let best = t, bd = th;
  for (const p of snapPoints(exclude)) { if (skipPlayhead && p === S.T) continue; const d = Math.abs(p - t); if (d < bd) { bd = d; best = p; } }
  if (best !== t) snapLine = best; return best;
}
function hitTimeline(x, y) {
  if (y < RULER) return { zone: 'ruler' };
  const r = curReel();
  for (const row of rows()) {
    if (y < row.y || y > row.y + row.h) continue;
    if (x < HEAD) return { zone: 'head', row };
    const t = tOf(x), tol = 7 / V().pps;
    if (row.kind === 'reels') { const q = S.project.reels.find(q => t >= q.clips[0].in && t <= q.clips[q.clips.length - 1].out); return q ? { zone: 'reel', reel: q } : { zone: 'empty' }; }
    if (row.kind === 'main') { const st = clipStarts(r); for (let i = 0; i < r.clips.length; i++) { const a = st[i], b = a + r.clips[i].out - r.clips[i].in; if (t >= a - tol && t <= b + tol) { const edge = Math.abs(t - a) < tol ? 'l' : Math.abs(t - b) < tol ? 'r' : null; return { zone: 'clip', i, clip: r.clips[i], edge }; } } return { zone: 'empty' }; }
    const tr = row.track;
    for (const it of [...tr.items].reverse()) { const a = itemStart(it), b = itemEnd(it, r); if (t >= a - tol && t <= b + tol) { const edge = tr.kind === 'caption' ? null : Math.abs(t - a) < tol ? 'l' : Math.abs(t - b) < tol ? 'r' : null; return { zone: 'item', it, tr, edge, row }; } }
    return { zone: 'empty', row };
  }
  return { zone: 'empty' };
}
tl.addEventListener('pointerdown', e => {
  if (!S.project) return;
  const rect = tl.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
  tl.setPointerCapture(e.pointerId);
  const h = hitTimeline(x, y), r = curReel();
  if (h.zone === 'head') { if (h.row.track) { snapshot(true); h.row.track.hidden = !h.row.track.hidden; save(); requestDraw(); } return; }
  if (h.zone === 'reel') { selectReel(h.reel.id, false); tlDrag = { kind: 'seek' }; setT(tOf(x)); return; }
  if (h.zone === 'clip') {
    S.sel = { kind: 'clip', id: h.clip.id }; renderProps();
    if (h.edge) { snapshot(true); tlDrag = { kind: 'clipEdge', clip: h.clip, edge: h.edge, x0: x, in0: h.clip.in, out0: h.clip.out }; }
    else { tlDrag = { kind: 'seek' }; setT(tOf(x)); }
    requestDraw(); return;
  }
  if (h.zone === 'item') {
    S.sel = { kind: 'item', id: h.it.id, trackId: h.tr.id, trackKind: h.tr.kind }; renderProps();
    if (h.tr.kind === 'caption') { setT(h.it.start + 0.01); tlDrag = { kind: 'none' }; requestDraw(); return; }
    snapshot(true);
    const it = h.it; if (it.full) { it.full = false; it.start = 0; it.dur = reelDur(r); }
    tlDrag = { kind: h.edge ? 'itemEdge' : 'itemMove', it, tr: h.tr, edge: h.edge, x0: x, s0: it.start, d0: it.dur, o0: it.offset || 0 };
    requestDraw(); return;
  }
  if (S.sel && h.zone === 'empty' && y > RULER) { S.sel = null; renderProps(); }
  tlDrag = { kind: 'seek' }; setT(tOf(x));
});
tl.addEventListener('pointermove', e => {
  const rect = tl.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
  if (!tlDrag) { const h = hitTimeline(x, y); tl.style.cursor = h.edge ? 'ew-resize' : h.zone === 'item' && h.tr.kind !== 'caption' ? 'grab' : 'default'; return; }
  const r = curReel(), dt = (x - (tlDrag.x0 ?? x)) / V().pps;
  if (tlDrag.kind === 'seek') { setT(tOf(x)); return; }
  if (tlDrag.kind === 'clipEdge') {
    const c = tlDrag.clip;
    if (tlDrag.edge === 'l') c.in = clamp(tlDrag.in0 + dt, 0, c.out - 0.2); else c.out = clamp(tlDrag.out0 + dt, c.in + 0.2, srcDur());
    relayoutCaptions(r); setT(tlDrag.edge === 'l' ? clipStarts(r)[r.clips.indexOf(c)] : clipStarts(r)[r.clips.indexOf(c)] + c.out - c.in - 0.03);
  } else if (tlDrag.kind === 'itemMove') {
    const it = tlDrag.it; let s = Math.max(0, tlDrag.s0 + dt); const s2 = snap(s, it, false), e2 = snap(s + it.dur, it, false);
    if (s2 !== s) s = s2; else if (e2 !== s + it.dur) s = e2 - it.dur;
    it.start = Math.max(0, s);
    const row = rows().find(rw => rw.kind === 'track' && y >= rw.y && y <= rw.y + rw.h);
    if (row && row.track !== tlDrag.tr && row.track.kind === tlDrag.tr.kind) { tlDrag.tr.items = tlDrag.tr.items.filter(i => i !== it); row.track.items.push(it); tlDrag.tr = row.track; S.sel.trackId = row.track.id; }
  } else if (tlDrag.kind === 'itemEdge') {
    const it = tlDrag.it;
    if (tlDrag.edge === 'l') { let s = snap(clamp(tlDrag.s0 + dt, 0, tlDrag.s0 + tlDrag.d0 - 0.1), it); if (it.type === 'audio') s = Math.max(s, tlDrag.s0 - tlDrag.o0); const d = tlDrag.s0 + tlDrag.d0 - s; if (it.type === 'audio') it.offset = tlDrag.o0 + (s - tlDrag.s0); it.start = s; it.dur = d; }
    else { let e2 = snap(tlDrag.s0 + Math.max(0.1, tlDrag.d0 + dt), it); if (it.type === 'audio' && it.srcDur) e2 = Math.min(e2, it.start + it.srcDur - (it.offset || 0)); it.dur = Math.max(0.1, e2 - it.start); }
  }
  requestDraw();
});
const tlUp = () => { if (tlDrag && !['seek', 'none'].includes(tlDrag.kind)) { cleanupTracks(curReel()); save(); renderProps(); renderLib(); } tlDrag = null; snapLine = null; requestDraw(); };
tl.addEventListener('pointerup', tlUp); tl.addEventListener('pointercancel', tlUp);
tl.addEventListener('wheel', e => {
  e.preventDefault(); const rect = tl.getBoundingClientRect(), v = V();
  if (e.ctrlKey || e.metaKey) { const at = tOf(e.clientX - rect.left), old = v.pps; v.pps = clamp(v.pps * (e.deltaY > 0 ? 0.85 : 1.18), fitPps(), 300); v.sx = Math.max(0, at - (at - v.sx) * old / v.pps); syncSlider(); }
  else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) { v.sx = clamp(v.sx + (e.deltaX || e.deltaY) / v.pps, 0, Math.max(0, tlTotal() - 1)); }
  else { const content = rows().reduce((m, rw) => Math.max(m, rw.y + rw.h + v.sy), 0); v.sy = clamp(v.sy + e.deltaY * 0.5, 0, Math.max(0, content - tl.clientHeight + 10)); if (content <= tl.clientHeight) v.sx = clamp(v.sx + e.deltaY / v.pps, 0, Math.max(0, tlTotal() - 1)); }
  requestDraw();
}, { passive: false });
function cleanupTracks(r) { if (!r) return; r.tracks = r.tracks.filter(t => t.items.length || t.kind === 'caption' && false); }

/* ============================== editing ops ============================== */
function overlayTrackFor(r, kind = 'overlay', start = 0, dur = 1) {
  for (const t of r.tracks) if (t.kind === kind && !t.tpl && !t.items.some(i => itemStart(i) < start + dur && itemEnd(i, r) > start)) return t;
  const t = { id: uid('t'), kind, items: [] };
  if (kind === 'audio') r.tracks.push(t); else { const ci = r.tracks.findIndex(x => x.kind === 'caption'); r.tracks.splice(ci < 0 ? r.tracks.length : ci, 0, t); }
  return t;
}
function addText(preset = {}) {
  const r = curReel(); if (!r) return toast('اختار ريل الأول');
  snapshot(true); const dur = Math.min(3, Math.max(0.5, reelDur(r) - S.T));
  const it = { id: uid('i'), type: 'text', start: S.T, dur, full: false, text: 'اكتب النص هنا', font: S.fonts[0]?.v[0].f, size: 0.07, color: '#ffffff', stroke: '#000000', strokeW: 0.12, bold: true, shadow: true, bgOn: false, bgColor: '#000000', bgAlpha: 0.55, align: 'center', maxW: 0.86, x: 0.5, y: 0.3, opacity: 1, anim: 'pop', ...preset };
  const t = overlayTrackFor(r, 'overlay', it.start, it.dur); t.items.push(it);
  S.sel = { kind: 'item', id: it.id, trackId: t.id, trackKind: 'overlay' }; save(); refreshAll();
}
async function addImage(asset) {
  const r = curReel(); if (!r) return toast('اختار ريل الأول');
  snapshot(true); const it = { id: uid('i'), type: 'image', start: 0, dur: reelDur(r), full: true, asset: asset.id, ratio: asset.ratio, w: 0.22, x: 0.82, y: 0.1, opacity: 1, anim: 'none' };
  const t = overlayTrackFor(r, 'overlay', 0, reelDur(r)); t.items.push(it);
  S.sel = { kind: 'item', id: it.id, trackId: t.id, trackKind: 'overlay' }; save(); refreshAll();
}
function addAudio(m) {
  const r = curReel(); if (!r) return toast('اختار ريل الأول');
  snapshot(true); const dur = Math.min(m.dur || reelDur(r), reelDur(r) - S.T) || reelDur(r);
  const it = { id: uid('i'), type: 'audio', start: S.T, dur, asset: m.id, name: m.name, offset: 0, vol: 0.3, srcDur: m.dur };
  const t = overlayTrackFor(r, 'audio', it.start, it.dur); t.items.push(it);
  S.sel = { kind: 'item', id: it.id, trackId: t.id, trackKind: 'audio' }; save(); refreshAll();
}
function selected() {
  const r = curReel(); if (!r || !S.sel) return null;
  if (S.sel.kind === 'clip') { const i = r.clips.findIndex(c => c.id === S.sel.id); return i < 0 ? null : { kind: 'clip', clip: r.clips[i], i }; }
  const f = findItem(r, S.sel.id); return f ? { kind: 'item', ...f } : null;
}
function splitAtPlayhead() {
  const r = curReel(); if (!r) return; const T = S.T, sel = selected();
  if (sel?.kind === 'item' && sel.tr.kind !== 'caption') {
    const it = sel.it, a = itemStart(it), b = itemEnd(it, r); if (T <= a + 0.05 || T >= b - 0.05) return toast('حرّك المؤشر جوه العنصر');
    snapshot(true); if (it.full) { it.full = false; it.start = 0; it.dur = reelDur(r); }
    const c2 = { ...clone(it), id: uid('i'), start: T, dur: b - T }; if (it.type === 'audio') c2.offset = (it.offset || 0) + (T - a);
    it.dur = T - a; sel.tr.items.push(c2); save(); refreshAll(); return;
  }
  const m = tlToSrc(r, T); if (!m) return; const c = m.clip;
  if (m.src <= c.in + 0.05 || m.src >= c.out - 0.05) return toast('المؤشر على حافة مقطع');
  snapshot(true); const c2 = { ...clone(c), id: uid('c'), in: m.src }; c.out = m.src; r.clips.splice(m.i + 1, 0, c2);
  S.sel = { kind: 'clip', id: c2.id }; relayoutCaptions(r); save(); refreshAll(); toast('اتقسم المقطع');
}
function deleteSelected() {
  const r = curReel(), sel = selected(); if (!sel) return;
  snapshot(true);
  if (sel.kind === 'clip') { if (r.clips.length === 1) return toast('لازم يفضل مقطع واحد على الأقل'); r.clips.splice(sel.i, 1); relayoutCaptions(r); setT(Math.min(S.T, reelDur(r))); }
  else { sel.tr.items = sel.tr.items.filter(i => i !== sel.it); cleanupTracks(r); }
  S.sel = null; save(); refreshAll();
}
function duplicateSelected() {
  const r = curReel(), sel = selected(); if (!sel) return; snapshot(true);
  if (sel.kind === 'clip') { const c = { ...clone(sel.clip), id: uid('c') }; r.clips.splice(sel.i + 1, 0, c); relayoutCaptions(r); }
  else if (sel.tr.kind !== 'caption') { const c = { ...clone(sel.it), id: uid('i') }; if (!c.full) { c.start = itemEnd(sel.it, r); } const t = overlayTrackFor(r, sel.tr.kind === 'audio' ? 'audio' : 'overlay', c.start, c.dur || 1); t.items.push(c); S.sel = { kind: 'item', id: c.id, trackId: t.id, trackKind: t.kind }; }
  save(); refreshAll();
}
$('#tbUndo').onclick = () => undoRedo(undoStack, redoStack); $('#tbRedo').onclick = () => undoRedo(redoStack, undoStack);
$('#tbSplit').onclick = splitAtPlayhead; $('#tbDelete').onclick = deleteSelected; $('#tbDup').onclick = duplicateSelected;
$('#tbText').onclick = () => addText(); $('#tbCaps').onclick = () => { S.lib = 'captions'; renderLib(); };
$('#tbMagnet').onclick = () => { S.magnet = !S.magnet; $('#tbMagnet').classList.toggle('on', S.magnet); };

/* ============================== auto captions (Whisper) ============================== */
let worker = null;
function asrCall(msg, onEvt) {
  return new Promise((res, rej) => {
    worker ||= new Worker('asr-worker.js', { type: 'module' });
    const id = uid('q');
    const h = e => { const d = e.data; if (d.type === 'download') { onEvt?.(d); return; } if (d.id !== id) return; worker.removeEventListener('message', h); d.type === 'error' ? rej(new Error(d.message)) : res(d); };
    worker.addEventListener('message', h); worker.addEventListener('error', e => rej(new Error(e.message || 'worker error')), { once: true });
    worker.postMessage({ ...msg, id }, msg.audio ? [msg.audio.buffer] : []);
  });
}
async function decodeMono16k(s, e) {
  const input = new Input({ source: new BlobSource(S.file), formats: ALL_FORMATS });
  const at = await input.getPrimaryAudioTrack(); if (!at) throw new Error('الفيديو مفيهوش صوت');
  const len = Math.max(1, Math.ceil((e - s) * 16000)), oc = new OfflineAudioContext(1, len, 16000);
  for await (const { buffer, timestamp } of new AudioBufferSink(at).buffers(Math.max(0, s - 0.05), e)) {
    const src = oc.createBufferSource(); src.buffer = buffer; src.connect(oc.destination);
    const when = timestamp - s; if (when < 0) { if (-when < buffer.duration) src.start(0, -when); } else src.start(when);
  }
  return (await oc.startRendering()).getChannelData(0);
}
function coveredByTranscript(r) { const R = S.transcript?.ranges || []; return r.clips.every(c => R.some(([a, b]) => a <= c.in + 0.05 && b >= c.out - 0.05)); }
function uncovered(a, b) {
  let parts = [[a, b]];
  for (const [x, y] of S.transcript.ranges) parts = parts.flatMap(([p, q]) => (y <= p || x >= q) ? [[p, q]] : [[p, Math.max(p, x)], [Math.min(q, y), q]].filter(([u, v]) => v - u > 0.3));
  return parts;
}
function addRange(a, b) {
  const R = [...S.transcript.ranges, [a, b]].sort((x, y) => x[0] - y[0]), out = [];
  for (const [x, y] of R) { if (out.length && x <= out[out.length - 1][1] + 0.01) out[out.length - 1][1] = Math.max(out[out.length - 1][1], y); else out.push([x, y]); }
  S.transcript.ranges = out;
}
async function transcribe(ranges, opt, onProg) {
  S.transcript ||= { words: [], ranges: [] };
  const loadRes = await asrCall({ type: 'load', quality: opt.quality }, d => onProg({ phase: 'download', p: d.loaded / d.total, loaded: d.loaded, total: d.total }));
  const WIN = 90; let total = ranges.reduce((a, [x, y]) => a + (y - x), 0), done = 0;
  for (const [a, b] of ranges) {
    for (let w0 = a; w0 < b - 0.05; w0 += WIN) {
      const w1 = Math.min(b, w0 + WIN), e1 = Math.min(srcDur(), w1 + (w1 < b ? 1.5 : 0.3)), s0 = Math.max(0, w0 - 0.3);
      onProg({ phase: 'run', p: done / total, device: loadRes.device });
      const audio = await decodeMono16k(s0, e1);
      const res = await asrCall({ type: 'run', audio, language: opt.lang || null }); (window.__asrLog ||= []).push({ w0, text: res.text, n: res.chunks.length, seg: res.segmentLevel });
      const words = [];
      for (const ch of res.chunks) {
        const [cs, ce] = ch.timestamp || []; if (cs == null) continue;
        const toks = res.segmentLevel ? ch.text.trim().split(/\s+/).filter(Boolean) : [ch.text.trim()];
        const end = ce ?? cs + 0.4, step = (end - cs) / Math.max(1, toks.length);
        toks.forEach((t, k) => { if (t) words.push({ t, s: s0 + cs + k * step, e: s0 + cs + (k + 1) * step }); });
      }
      const keep = dropHallucinations(words).filter(w => w.s >= w0 - 0.15 && w.s < w1);
      S.transcript.words = S.transcript.words.filter(w => w.s < w0 || w.s >= w1).concat(keep).sort((x, y) => x.s - y.s);
      addRange(w0, w1); done += w1 - w0;
    }
  }
  await DB.set('tr:' + S.project.id, S.transcript);
  onProg({ phase: 'done', p: 1 });
}
// Whisper sometimes "hears" stock phrases in silence/music; drop those.
const HALLUCINATIONS = ['اشتركوا في القناة', 'ترجمة نانسي قنقر', 'شكرا للمشاهدة', 'لا تنسوا الاشتراك', 'نانسي قنقر', 'Thanks for watching', 'Subtitles by'];
function dropHallucinations(words) {
  const norm = t => t.replace(/[\u064B-\u0652.،,!?؟]/g, '').trim();
  const text = words.map(w => norm(w.t)).join(' ');
  let out = words;
  for (const h of HALLUCINATIONS) { const hw = h.split(' '); for (let i = 0; i + hw.length <= out.length; i++) if (hw.every((x, k) => norm(out[i + k].t) === x)) { out = out.slice(0, i).concat(out.slice(i + hw.length)); i--; } }
  return text ? out : words;
}
function buildCaptions(r) {
  const st = r.capStyle, W = S.transcript?.words || [], caps = [];
  for (const c of r.clips) {
    const ws = W.filter(w => w.s >= c.in - 0.05 && w.s < c.out - 0.02); let cur = [];
    const flush = () => { if (cur.length) caps.push({ id: uid('k'), type: 'caption', words: cur.map(w => ({ t: w.t, ss: w.s, se: w.e })), text: cur.map(w => w.t).join(' '), start: 0, dur: 0 }); cur = []; };
    for (const w of ws) {
      const prev = cur[cur.length - 1];
      if (prev && (w.s - prev.e > 0.6 || cur.length >= st.wpc || w.e - cur[0].s > 3.2)) flush();
      cur.push(w); if (/[.!?؟،,؛]$/.test(w.t)) flush();
    }
    flush();
  }
  let tr = capTrack(r); if (!tr) { tr = { id: uid('t'), kind: 'caption', items: [] }; r.tracks.push(tr); }
  tr.items = caps; relayoutCaptions(r);
}
function relayoutCaptions(r) {
  const tr = capTrack(r); if (!tr) return; const st = clipStarts(r), end = reelDur(r);
  for (const cap of tr.items) {
    for (const w of cap.words || []) { const T = srcToTl(r, w.ss, st); if (T == null) { w.ts = null; continue; } w.ts = T; w.te = Math.min(T + Math.max(0.05, w.se - w.ss), end); }
    const vis = (cap.words || []).filter(w => w.ts != null);
    if (!vis.length) { cap.dead = true; continue; } cap.dead = false;
    cap.start = vis[0].ts; cap.dur = Math.max(0.2, vis[vis.length - 1].te - cap.start);
    if (!cap.edited) cap.text = vis.map(w => w.t).join(' ');
  }
  tr.items = tr.items.filter(c => !c.dead).sort((a, b) => a.start - b.start);
  for (let i = 0; i < tr.items.length - 1; i++) { const a = tr.items[i], b = tr.items[i + 1]; if (b.start - (a.start + a.dur) < 0.35) a.dur = Math.max(0.1, b.start - a.start); else a.dur += 0.15; }
}
async function runCaptions(reels, btn, progEl) {
  if (!S.file) return toast('اختار ملف الحلقة الأول');
  const opt = { quality: S.settings.asrQuality, lang: S.settings.asrLang };
  const ranges = []; for (const r of reels) for (const c of r.clips) ranges.push(...uncovered(Math.max(0, c.in - 0.3), Math.min(srcDur(), c.out + 0.3)));
  btn.disabled = true; const bar = progEl.querySelector('i'), lab = progEl.querySelector('span');
  try {
    if (ranges.length) await transcribe(ranges, opt, p => {
      bar.style.width = (p.p * 100).toFixed(1) + '%';
      lab.textContent = p.phase === 'download' ? `تحميل نموذج الترجمة (مرة واحدة بس): ${(p.loaded / 1e6).toFixed(0)} / ${(p.total / 1e6).toFixed(0)} ميجا` : p.phase === 'run' ? `جاري التفريغ... ${Math.round(p.p * 100)}%  (${p.device === 'webgpu' ? 'كارت الشاشة' : 'المعالج'})` : 'تم';
    });
    for (const r of reels) { if (r.id === S.reelId) snapshot(true); buildCaptions(r); }
    save(); refreshAll(); toast('اتعملت الترجمة لـ ' + reels.length + ' ريل');
  } catch (e) { console.error(e); lab.textContent = 'حصل خطأ: ' + e.message; toast('فشل التفريغ: ' + e.message, 6000); }
  finally { btn.disabled = false; }
}

/* ============================== project management ============================== */
let saveT;
function save() { if (!S.project) return; clearTimeout(saveT); saveT = setTimeout(async () => { S.project.updated = Date.now(); await DB.set('proj:' + S.project.id, S.project); }, 400); }
const saveSettings = () => DB.set('settings', S.settings);
const saveTemplates = () => DB.set('templates', S.templates);
async function listProjects() { const keys = (await DB.keys()).filter(k => String(k).startsWith('proj:')); return (await Promise.all(keys.map(k => DB.get(k)))).filter(Boolean).sort((a, b) => b.updated - a.updated); }
function loadVideoFile(file) {
  return new Promise((res, rej) => {
    if (vid.src) URL.revokeObjectURL(vid.src); vid.src = URL.createObjectURL(file); S.file = file;
    vid.onloadedmetadata = () => res({ duration: vid.duration, width: vid.videoWidth, height: vid.videoHeight });
    vid.onerror = () => rej(new Error('صيغة الفيديو ده مش مدعومة للعرض'));
  });
}
async function newProjectFromFile(file) {
  const info = await loadVideoFile(file);
  S.project = { id: uid('p'), name: file.name.replace(/\.[^.]+$/, ''), created: Date.now(), updated: Date.now(), source: { name: file.name, size: file.size, ...info }, reels: [], media: [] };
  S.transcript = { words: [], ranges: [] }; S.reelId = null; S.sel = null; S.mark = { in: null, out: null };
  await DB.set('proj:' + S.project.id, S.project); await DB.set('lastProject', S.project.id);
  closeModal(); setMode('episode'); toast('اتفتح المشروع. حدد بداية ونهاية كل ريل من الحلقة');
}
async function openProject(id) {
  const p = await DB.get('proj:' + id); if (!p) return;
  S.project = migrateProject(p); S.transcript = await DB.get('tr:' + id) || { words: [], ranges: [] };
  S.reelId = null; S.sel = null; S.mark = { in: null, out: null }; await DB.set('lastProject', id);
  if (!S.file || S.file.name !== p.source.name || S.file.size !== p.source.size) { S.file = null; vid.removeAttribute('src'); vid.load(); }
  closeModal(); setMode('episode');
}
function updateStageMsg() {
  const m = $('#stageMsg');
  if (!S.project) { m.innerHTML = `<h2>ابدأ مشروع جديد</h2><div class="muted">افتح حلقة البودكاست أو الدرس وقطّعها لريلز كتير في مشروع واحد</div><button class="primary" id="msgNew">${icon('film')}اختار فيديو الحلقة</button>`; $('#msgNew').onclick = () => pickFile('#fileVideo', newProjectFromFile); return; }
  if (!S.file) { m.innerHTML = `<h2>محتاج ملف الحلقة الأصلي</h2><div class="muted">${esc(S.project.source.name)}</div><button class="primary" id="msgRelink">${icon('folder-open')}اختار الملف</button>`; $('#msgRelink').onclick = () => pickFile('#fileVideo', async f => { if (f.size !== S.project.source.size && !confirm('الملف ده مختلف عن الأصلي، تكمل؟')) return; await loadVideoFile(f); updateStageMsg(); requestDraw(); }); return; }
  if (S.mode === 'reel' && !curReel()) { m.innerHTML = `<h2>مفيش ريل مختار</h2><div class="muted">اعمل ريلز من وضع «تقطيع الحلقة» أو اختار ريل من القائمة</div>`; return; }
  m.innerHTML = '';
}
function pickFile(sel, cb) { const i = $(sel); i.value = ''; i.onchange = () => { if (i.files[0]) Promise.resolve(cb(i.files[0])).catch(e => toast('خطأ: ' + e.message)); }; i.click(); }
$('#projName').oninput = e => { if (S.project) { S.project.name = e.target.value; save(); } };

function setMode(m) {
  if (m === 'reel' && !curReel() && S.project?.reels.length) S.reelId = S.project.reels[0].id;
  S.mode = m; vid.pause(); S.sel = null;
  document.body.classList.toggle('ep', m === 'episode'); document.body.classList.toggle('rl', m === 'reel');
  $('#modeSwitch').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.mode === m));
  const r = curReel();
  if (m === 'reel' && r) setT(0); else setT(r && m === 'episode' ? r.clips[0].in : vid.currentTime || 0);
  refreshAll(); fitTimeline();
}
$('#modeSwitch').querySelectorAll('button').forEach(b => b.onclick = () => setMode(b.dataset.mode));
function selectReel(id, enter = true) {
  S.reelId = id; S.sel = null;
  if (enter) setMode('reel'); else { refreshAll(); }
}
function refreshAll() { $('#projName').value = S.project?.name || ''; renderLib(); renderProps(); sizeStage(); sizeTimeline(); updateStageMsg(); requestDraw(); }
function addReelFromMarks() {
  if (!S.project || !S.file) return toast('افتح الحلقة الأول');
  let a = S.mark.in ?? S.T, b = S.mark.out; if (b == null || b <= a) b = Math.min(srcDur(), a + 60);
  const r = newReel(a, b); S.project.reels.push(r); S.mark = { in: null, out: null }; S.reelId = r.id;
  save(); refreshAll(); toast(`اتعمل ${r.name} (${fmt(b - a)})`);
}
$('#btnIn').onclick = () => { S.mark.in = S.T; if (S.mark.out != null && S.mark.out <= S.mark.in) S.mark.out = null; requestDraw(); };
$('#btnOut').onclick = () => { S.mark.out = S.T; if (S.mark.in != null && S.mark.in >= S.mark.out) S.mark.in = null; requestDraw(); };
$('#btnAddReel').onclick = addReelFromMarks;
$('#btnPlay').onclick = togglePlay; $('#btnBack').onclick = () => setT(S.T - 1); $('#btnFwd').onclick = () => setT(S.T + 1);
document.addEventListener('keydown', e => {
  if (e.target.matches('input,textarea,select') || !$('#modal').hidden) return;
  const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && k === 'z') { e.preventDefault(); undoRedo(undoStack, redoStack); return; }
  if (ctrl && (k === 'y' || (e.shiftKey && k === 'z'))) { e.preventDefault(); undoRedo(redoStack, undoStack); return; }
  if (ctrl && k === 'b') { e.preventDefault(); splitAtPlayhead(); return; }
  if (k === ' ') { e.preventDefault(); togglePlay(); }
  else if (k === 'arrowleft') setT(S.T - (e.shiftKey ? 5 : 1)); else if (k === 'arrowright') setT(S.T + (e.shiftKey ? 5 : 1));
  else if (k === ',') setT(S.T - 1 / 30); else if (k === '.') setT(S.T + 1 / 30);
  else if (S.mode === 'episode') { if (k === 'i') $('#btnIn').click(); else if (k === 'o') $('#btnOut').click(); else if (k === 'enter') addReelFromMarks(); }
  else { if (k === 's') splitAtPlayhead(); else if (k === 'delete' || k === 'backspace') deleteSelected(); else if (k === 'escape') { S.sel = null; renderProps(); requestDraw(); } }
});

/* ============================== UI helpers ============================== */
const html = s => { const d = document.createElement('div'); d.innerHTML = s; return d.children.length === 1 ? d.firstElementChild : d; };
function rangeRow(label, val, min, max, step, onInput, show = v => v) {
  const d = html(`<div class="row"><label>${label}</label><input type="range" min="${min}" max="${max}" step="${step}" value="${val}" dir="ltr"><span class="val mono">${show(val)}</span></div>`);
  const i = d.querySelector('input'), o = d.querySelector('.val');
  i.oninput = () => { snapshot(); const v = +i.value; o.textContent = show(v); onInput(v); requestDraw(); save(); };
  return d;
}
function segRow(label, opts, cur, onPick) {
  const d = html(`<div class="row"><label>${label}</label><div class="seg">${opts.map(([v, t]) => `<button data-v="${v}" class="${String(v) === String(cur) ? 'on' : ''}">${t}</button>`).join('')}</div></div>`);
  d.querySelectorAll('button').forEach(b => b.onclick = () => { snapshot(true); onPick(b.dataset.v); save(); requestDraw(); renderProps(); });
  return d;
}
function colorRow(label, val, on) { const d = html(`<div class="row"><label>${label}</label><input type="color" value="${val}"></div>`); d.querySelector('input').oninput = e => { snapshot(); on(e.target.value); requestDraw(); save(); }; return d; }
function checkRow(label, val, on) { const d = html(`<div class="row"><label>${label}</label><input type="checkbox" ${val ? 'checked' : ''}></div>`); d.querySelector('input').onchange = e => { snapshot(true); on(e.target.checked); requestDraw(); save(); renderProps(); }; return d; }
function sect(title, ...kids) { const d = html(`<div class="sect"><h4>${title}</h4></div>`); kids.flat().forEach(k => k && d.append(k)); return d; }
function fontRow(cur, on) { const d = html(`<div class="row"><label>الخط</label><button style="flex:1;justify-content:flex-start;overflow:hidden">${esc(fontLabel(cur))}</button></div>`); d.querySelector('button').onclick = () => fontPicker(cur, f => { snapshot(true); on(f); ensureFont(f); save(); renderProps(); requestDraw(); }); return d; }

/* ============================== library panel ============================== */
$('#libTabs').querySelectorAll('button').forEach(b => b.onclick = () => { S.lib = b.dataset.lib; renderLib(); });
function renderLib() {
  $('#libTabs').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.lib === S.lib));
  const L = $('#lib'); L.innerHTML = '';
  if (!S.project) { L.innerHTML = '<div class="empty">افتح مشروع علشان تبدأ</div>'; return; }
  const r = curReel();
  if (S.lib === 'reels') {
    if (!S.project.reels.length) { L.innerHTML = `<div class="empty">لسه مفيش ريلز.<br>في وضع «تقطيع الحلقة» حدد <span class="kbd">بداية</span> و <span class="kbd">نهاية</span> واضغط <span class="kbd">ريل جديد</span>.</div>`; return; }
    S.project.reels.forEach((q, i) => {
      const d = html(`<div class="card ${q.id === S.reelId ? 'sel' : ''}"><span class="sw" style="background:${COLORS[i % COLORS.length]}"></span><div class="info"><div class="nm">${esc(q.name)}</div><div class="meta mono">${fmt(q.clips[0].in, 0)} · ${fmt(reelDur(q))} · ${ASPECT_LABEL(q.aspect)}${capTrack(q)?.items.length ? ' · CC' : ''}</div></div><input type="checkbox" title="ضمن التصدير" ${q.include ? 'checked' : ''}></div>`);
      d.onclick = e => { if (e.target.type === 'checkbox') return; selectReel(q.id, S.mode === 'reel' || e.detail >= 2); if (S.mode === 'episode') setT(q.clips[0].in); };
      d.ondblclick = () => selectReel(q.id, true);
      d.querySelector('input').onchange = e => { q.include = e.target.checked; save(); };
      L.append(d);
    });
    L.append(html(`<div class="hint" style="margin-top:8px">اضغط مرتين على الريل لفتحه في التحرير.</div>`));
  } else if (S.lib === 'media') {
    L.append(html(`<div class="row"><button class="block" id="mImg">${icon('image')}استيراد صورة / شعار</button></div>`));
    L.append(html(`<div class="row"><button class="block" id="mAud">${icon('music')}استيراد موسيقى / صوت</button></div>`));
    $('#mImg').onclick = () => pickFile('#fileImage', async f => { const a = await addImageAsset(f); renderLib(); if (r) addImage(a); });
    $('#mAud').onclick = () => pickFile('#fileAudio', async f => { const a = await addAudioAsset(f); renderLib(); if (r) addAudio(a); });
    L.append(html(`<div class="media"><div class="ph">${icon('file-video')}</div><div class="info" style="flex:1;min-width:0"><div class="nm" style="overflow:hidden;text-overflow:ellipsis">${esc(S.project.source.name)}</div><div class="meta muted mono">${fmt(srcDur(), 0)} · ${S.project.source.width}×${S.project.source.height}</div></div></div>`));
    for (const m of S.project.media || []) {
      const d = html(`<div class="media" title="اضغط لإضافته للريل">${m.kind === 'image' ? `<img>` : `<div class="ph">${icon('music')}</div>`}<div style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(m.name)}</div>${icon('plus')}</div>`);
      if (m.kind === 'image') DB.get('asset:' + m.id).then(u => { const im = d.querySelector('img'); if (im && u) im.src = u; });
      d.onclick = () => m.kind === 'image' ? addImage(m) : addAudio(m);
      L.append(d);
    }
  } else if (S.lib === 'text') {
    L.append(html(`<button class="primary block" id="tAdd">${icon('plus')}إضافة نص</button>`));
    $('#tAdd').onclick = () => addText();
    const presets = [
      { label: 'عنوان', p: { size: 0.085, color: '#ffffff', strokeW: 0.14, y: 0.2 } },
      { label: 'أصفر بارز', p: { size: 0.08, color: '#ffd400', strokeW: 0.16, y: 0.25 } },
      { label: 'شريط أسود', p: { size: 0.06, color: '#ffffff', strokeW: 0, bgOn: true, bgColor: '#000000', bgAlpha: 0.7, y: 0.8 } },
      { label: 'شريط أبيض', p: { size: 0.06, color: '#111111', strokeW: 0, shadow: false, bgOn: true, bgColor: '#ffffff', bgAlpha: 0.95, y: 0.8 } },
      { label: 'اسم المتحدث', p: { size: 0.045, color: '#ffffff', strokeW: 0.1, y: 0.88, bold: false } },
      { label: 'هادي', p: { size: 0.065, color: '#e8f5ff', strokeW: 0, shadow: true, y: 0.5, bold: false, anim: 'fade' } },
    ];
    const g = html(`<div class="presets" style="margin-top:10px"></div>`);
    presets.forEach(pr => { const d = html(`<div class="preset" style="color:${pr.p.color};${pr.p.bgOn ? `background:${pr.p.bgColor}` : ''};${pr.p.strokeW ? '-webkit-text-stroke:1px #000;' : ''}font-weight:700">${pr.label}</div>`); d.onclick = () => addText({ ...pr.p, text: pr.label }); g.append(d); });
    L.append(g);
  } else if (S.lib === 'captions') renderCaptionsLib(L, r);
  else if (S.lib === 'tpl') renderTplLib(L, r);
}
function renderCaptionsLib(L, r) {
  const st = S.settings; st.asrQuality ||= Host.kind === 'android' ? 'medium' : 'high';
  L.append(html(`<div class="hint">تفريغ صوت الحلقة لكلام مكتوب بتوقيت كل كلمة (نموذج Whisper)، وبيشتغل على جهازك من غير نت بعد أول تحميل للنموذج.</div>`));
  L.append(segRow('اللغة', [['arabic', 'عربي'], ['english', 'إنجليزي'], ['', 'تلقائي']], st.asrLang ?? 'arabic', v => { st.asrLang = v; saveSettings(); renderLib(); }));
  L.append(segRow('الدقة', [['high', 'عالية جداً'], ['medium', 'متوسطة'], ['fast', 'سريعة']], st.asrQuality, v => { st.asrQuality = v; saveSettings(); renderLib(); }));
  L.append(html(`<div class="hint">${st.asrQuality === 'high' ? 'Whisper Large v3 Turbo: أدق نموذج، تحميله حوالي 1.6 جيجا مرة واحدة، والأفضل يشتغل على كارت الشاشة.' : st.asrQuality === 'medium' ? 'Whisper Small: دقة كويسة، تحميل حوالي 300 ميجا. مناسب للموبايل.' : 'Whisper Base: سريع، تحميل حوالي 100 ميجا، دقته أقل.'}</div>`));
  const prog = html(`<div style="margin:10px 0"><div class="prog"><i></i></div><span class="hint"></span></div>`);
  const b1 = html(`<button class="primary block" ${r ? '' : 'disabled'}>${icon('captions')}ترجمة الريل الحالي</button>`);
  const b2 = html(`<button class="block" style="margin-top:6px">${icon('list-video')}ترجمة كل الريلز المختارة</button>`);
  b1.onclick = () => runCaptions([r], b1, prog); b2.onclick = () => runCaptions(S.project.reels.filter(q => q.include), b2, prog);
  L.append(b1, b2, prog);
  const done = S.transcript?.ranges.reduce((a, [x, y]) => a + y - x, 0) || 0;
  if (done) L.append(html(`<div class="hint">اتفرّغ ${fmt(done, 0)} من الحلقة. الريلز الجديدة اللي في نفس الأجزاء بتاخد الترجمة فوراً.</div>`));
  const ct = r && capTrack(r);
  if (ct?.items.length) {
    L.append(html(`<hr><div class="sect"><h4>نصوص الترجمة (اضغط على التوقيت للانتقال)</h4></div>`));
    const list = html(`<div class="capList"></div>`);
    ct.items.forEach(cap => {
      const d = html(`<div class="capRow"><span class="mono">${fmt(cap.start, 1)}</span><input dir="auto" value="${esc(cap.text)}"></div>`);
      d.querySelector('.mono').onclick = () => setT(cap.start + 0.01);
      d.querySelector('input').onchange = e => { snapshot(true); cap.text = e.target.value; cap.edited = true; save(); requestDraw(); };
      list.append(d);
    });
    L.append(list);
    L.append(html(`<div class="hint">تنسيق شكل الترجمة من لوحة الخصائص لما تختار الترجمة في التايم لاين أو على الشاشة.</div>`));
  }
}

/* ============================== properties panel ============================== */
function renderProps() {
  const P = $('#props'); P.innerHTML = ''; const r = curReel(), title = $('#propsTitle');
  if (!S.project) { title.textContent = 'الخصائص'; return; }
  if (S.mode === 'episode') {
    title.textContent = 'تقطيع الحلقة';
    P.append(html(`<div class="hint">
      ١. شغّل الحلقة واتنقل في التايم لاين (Ctrl + عجلة الماوس للتكبير).<br>
      ٢. عند بداية المقطع اضغط <span class="kbd">بداية</span> (أو حرف I)، وعند نهايته <span class="kbd">نهاية</span> (أو O).<br>
      ٣. اضغط <span class="kbd">ريل جديد</span> (أو Enter). الريل الجديد بياخد القالب الافتراضي، وبياخد الترجمة لو الجزء ده متفرّغ.<br>
      ٤. افتح أي ريل في «تحرير الريل» وعدّل فيه براحتك.<br>
      ٥. «تصدير» بيطلّع كل الريلز المختارة مرة واحدة.<br><br>
      <span class="kbd">مسافة</span> تشغيل · <span class="kbd">← →</span> ثانية · <span class="kbd">, .</span> فريم</div><hr>
      <div class="muted">${esc(S.project.source.name)}<br>${fmt(srcDur(), 0)} · ${S.project.source.width}×${S.project.source.height} · ${S.project.reels.length} ريل</div>`));
    return;
  }
  if (!r) { title.textContent = 'الخصائص'; return; }
  const sel = selected();
  if (!sel) return reelProps(P, r, title);
  if (sel.kind === 'clip') {
    title.textContent = 'مقطع فيديو'; const c = sel.clip;
    P.append(sect('المقطع', html(`<div class="row"><label>من</label><span class="mono">${fmt(c.in, 2)}</span></div>`), html(`<div class="row"><label>إلى</label><span class="mono">${fmt(c.out, 2)}</span></div>`), html(`<div class="row"><label>المدة</label><span class="mono">${fmt(c.out - c.in, 2)}</span></div>`)));
    P.append(sect('الصوت', rangeRow('مستوى الصوت', c.vol, 0, 2, 0.05, v => c.vol = v, v => Math.round(v * 100) + '%')));
    P.append(html(`<div class="hint">اسحب أطراف المقطع في التايم لاين علشان تقصّه. استخدم <span class="kbd">S</span> للتقسيم و <span class="kbd">Delete</span> لحذف جزء (زي السكتات).</div>`));
    return;
  }
  const it = sel.it;
  if (sel.tr.kind === 'caption') return captionProps(P, r, it, title);
  if (it.type === 'text') {
    title.textContent = 'نص';
    const ta = html(`<textarea dir="auto">${esc(it.text)}</textarea>`); ta.oninput = () => { snapshot(); it.text = ta.value; requestDraw(); save(); };
    P.append(sect('النص', ta, fontRow(it.font, f => it.font = f), rangeRow('الحجم', it.size, 0.02, 0.25, 0.002, v => it.size = v, v => (v * 100).toFixed(1)),
      colorRow('اللون', it.color, v => it.color = v), checkRow('عريض', it.bold, v => it.bold = v),
      segRow('المحاذاة', [['right', 'يمين'], ['center', 'وسط'], ['left', 'شمال']], it.align, v => it.align = v),
      rangeRow('عرض السطر', it.maxW, 0.2, 1, 0.01, v => it.maxW = v, v => Math.round(v * 100) + '%')));
    P.append(sect('الحدود والظل', colorRow('لون الحدود', it.stroke, v => it.stroke = v), rangeRow('سُمك الحدود', it.strokeW, 0, 0.4, 0.01, v => it.strokeW = v, v => Math.round(v * 100)), checkRow('ظل', it.shadow, v => it.shadow = v)));
    P.append(sect('الخلفية', checkRow('خلفية للنص', it.bgOn, v => it.bgOn = v), it.bgOn && colorRow('لون الخلفية', it.bgColor, v => it.bgColor = v), it.bgOn && rangeRow('الشفافية', it.bgAlpha, 0, 1, 0.05, v => it.bgAlpha = v, v => Math.round(v * 100) + '%')));
  } else if (it.type === 'image') {
    title.textContent = 'صورة';
    P.append(sect('الصورة', rangeRow('الحجم', it.w, 0.03, 1, 0.005, v => it.w = v, v => Math.round(v * 100))));
  } else if (it.type === 'audio') {
    title.textContent = 'صوت';
    P.append(sect(esc(it.name || 'صوت'), rangeRow('مستوى الصوت', it.vol ?? 1, 0, 1.5, 0.05, v => it.vol = v, v => Math.round(v * 100) + '%'), rangeRow('ظهور تدريجي', it.fadeIn || 0, 0, 5, 0.1, v => it.fadeIn = v, v => v.toFixed(1)), rangeRow('اختفاء تدريجي', it.fadeOut || 0, 0, 5, 0.1, v => it.fadeOut = v, v => v.toFixed(1))));
  }
  if (it.type !== 'audio') {
    P.append(sect('العرض', rangeRow('الشفافية', it.opacity ?? 1, 0.05, 1, 0.05, v => it.opacity = v, v => Math.round(v * 100) + '%'), segRow('الحركة', [['none', 'بدون'], ['fade', 'ظهور'], ['pop', 'قفزة']], it.anim || 'none', v => it.anim = v)));
    const pos = html(`<div class="row"><button class="small" data-a="c">توسيط أفقي</button><button class="small" data-a="full">طول الريل كله</button><button class="small" data-a="all">نسخ لكل الريلز</button></div>`);
    pos.querySelector('[data-a=c]').onclick = () => { snapshot(true); it.x = 0.5; save(); requestDraw(); };
    pos.querySelector('[data-a=full]').onclick = () => { snapshot(true); it.full = true; it.start = 0; save(); requestDraw(); };
    pos.querySelector('[data-a=all]').onclick = () => { for (const q of S.project.reels) if (q !== r) { const c = { ...clone(it), id: uid('i') }; overlayTrackFor(q, 'overlay', itemStart(c), c.dur || reelDur(q)).items.push(c); } save(); toast('اتنسخ لكل الريلز'); };
    P.append(pos);
  }
  P.append(html(`<div class="hint">${it.full ? 'ظاهر طول الريل.' : `من ${fmt(itemStart(it), 2)} لحد ${fmt(itemEnd(it, r), 2)}`} اسحبه في التايم لاين لتغيير التوقيت، أو من أطرافه لتغيير المدة.</div>`));
}
function captionProps(P, r, cap, title) {
  title.textContent = 'الترجمة'; const st = r.capStyle;
  if (cap) { const ta = html(`<textarea dir="auto">${esc(cap.text)}</textarea>`); ta.onchange = () => { snapshot(true); cap.text = ta.value; cap.edited = true; save(); requestDraw(); }; P.append(sect('نص الجملة الحالية', ta)); }
  P.append(sect('شكل الترجمة (لكل الريل)', fontRow(st.font, f => st.font = f), rangeRow('الحجم', st.size, 0.03, 0.16, 0.002, v => st.size = v, v => (v * 100).toFixed(1)),
    colorRow('اللون', st.color, v => st.color = v), checkRow('تلوين الكلمة الحالية', st.hlOn, v => st.hlOn = v), st.hlOn && colorRow('لون الكلمة', st.hl, v => st.hl = v),
    checkRow('عريض', st.bold, v => st.bold = v), colorRow('لون الحدود', st.stroke, v => st.stroke = v), rangeRow('سُمك الحدود', st.strokeW, 0, 0.4, 0.01, v => st.strokeW = v, v => Math.round(v * 100)),
    checkRow('ظل', st.shadow, v => st.shadow = v), checkRow('خلفية', st.bgOn, v => st.bgOn = v), st.bgOn && colorRow('لون الخلفية', st.bgColor, v => st.bgColor = v),
    rangeRow('المكان (رأسي)', st.y, 0.05, 0.95, 0.005, v => st.y = v, v => Math.round(v * 100) + '%'), rangeRow('عرض السطر', st.maxW, 0.3, 1, 0.01, v => st.maxW = v, v => Math.round(v * 100) + '%'),
    segRow('الحركة', [['none', 'بدون'], ['fade', 'ظهور'], ['pop', 'قفزة']], st.anim, v => st.anim = v)));
  const wpc = rangeRow('كلمات في الجملة', st.wpc, 1, 10, 1, v => st.wpc = v, v => v);
  wpc.querySelector('input').onchange = () => { buildCaptions(r); save(); requestDraw(); renderLib(); };
  P.append(sect('التقسيم', wpc));
  const b = html(`<div class="row"><button class="small" data-a="all">طبّق الشكل ده على كل الريلز</button><button class="small danger" data-a="del">حذف الترجمة</button></div>`);
  b.querySelector('[data-a=all]').onclick = () => { for (const q of S.project.reels) if (q !== r) { q.capStyle = clone(st); if (capTrack(q)) buildCaptions(q); } save(); toast('اتطبق على كل الريلز'); };
  b.querySelector('[data-a=del]').onclick = () => { snapshot(true); r.tracks = r.tracks.filter(t => t.kind !== 'caption'); S.sel = null; save(); refreshAll(); };
  P.append(b);
}
function reelProps(P, r, title) {
  title.textContent = r.name;
  const nm = html(`<div class="row"><label>اسم الريل</label><input value="${esc(r.name)}" style="flex:1"></div>`); nm.querySelector('input').oninput = e => { r.name = e.target.value; save(); renderLib(); };
  P.append(sect('الريل', nm, html(`<div class="row"><label>المدة</label><span class="mono">${fmt(reelDur(r), 2)}</span><span class="muted">${r.clips.length > 1 ? r.clips.length + ' مقاطع' : ''}</span></div>`)));
  P.append(sect('الإطار', segRow('المقاس', Object.keys(ASPECTS).map(a => [a, ASPECT_LABEL(a)]), r.aspect, v => { r.aspect = v; sizeStage(); renderLib(); }),
    segRow('الصورة', [['cover', 'ملء'], ['contain', 'كاملة']], r.fit, v => r.fit = v), segRow('الخلفية', [['blur', 'ضبابية'], ['color', 'لون']], r.bg, v => r.bg = v),
    r.bg === 'color' && colorRow('لون الخلفية', r.bgColor, v => r.bgColor = v),
    rangeRow('زوم', r.zoom, 0.3, 4, 0.01, v => r.zoom = v, v => v.toFixed(2) + 'x'), rangeRow('أفقي', r.panX, -1, 1, 0.005, v => r.panX = v, v => Math.round(v * 100)), rangeRow('رأسي', r.panY, -1, 1, 0.005, v => r.panY = v, v => Math.round(v * 100))));
  const rs = html(`<div class="row"><button class="small" data-a="reset">إعادة الضبط</button><button class="small" data-a="all">طبّق الإطار على كل الريلز</button></div>`);
  rs.querySelector('[data-a=reset]').onclick = () => { snapshot(true); r.zoom = 1; r.panX = 0; r.panY = 0; save(); renderProps(); requestDraw(); };
  rs.querySelector('[data-a=all]').onclick = () => { for (const q of S.project.reels) Object.assign(q, { aspect: r.aspect, fit: r.fit, bg: r.bg, bgColor: r.bgColor, zoom: r.zoom, panX: r.panX, panY: r.panY, adj: { ...r.adj } }); save(); toast('اتطبق على كل الريلز'); };
  P.append(rs);
  P.append(sect('الألوان', rangeRow('الإضاءة', r.adj.b, -0.5, 0.5, 0.01, v => r.adj.b = v, v => Math.round(v * 100)), rangeRow('التباين', r.adj.c, -0.5, 0.8, 0.01, v => r.adj.c = v, v => Math.round(v * 100)), rangeRow('التشبع', r.adj.s, -1, 1, 0.01, v => r.adj.s = v, v => Math.round(v * 100))));
  P.append(sect('الصوت والانتقال', rangeRow('الصوت العام', r.volume, 0, 2, 0.05, v => r.volume = v, v => Math.round(v * 100) + '%'), rangeRow('ظهور تدريجي', r.fadeIn, 0, 3, 0.1, v => r.fadeIn = v, v => v.toFixed(1) + 'ث'), rangeRow('اختفاء تدريجي', r.fadeOut, 0, 3, 0.1, v => r.fadeOut = v, v => v.toFixed(1) + 'ث'), checkRow('تعتيم الصورة معاهم', r.fadeVideo !== false, v => r.fadeVideo = v)));
  const ops = html(`<div class="row"><button class="small" data-a="dup">نسخة من الريل</button><button class="small danger" data-a="del">حذف الريل</button></div>`);
  ops.querySelector('[data-a=dup]').onclick = () => { const c = clone(r); c.id = uid('r'); c.name = r.name + ' (نسخة)'; S.project.reels.splice(S.project.reels.indexOf(r) + 1, 0, c); S.reelId = c.id; save(); refreshAll(); };
  ops.querySelector('[data-a=del]').onclick = () => { if (!confirm('حذف ' + r.name + '؟')) return; S.project.reels = S.project.reels.filter(x => x !== r); S.reelId = S.project.reels[0]?.id || null; save(); if (!S.reelId) setMode('episode'); else refreshAll(); };
  P.append(ops);
}

/* ============================== templates ============================== */
function applyTemplate(reel, tpl) {
  reel.tracks = reel.tracks.filter(t => !t.tpl);
  const items = (tpl.items || tpl.layers || []).map(l => { const c = { ...clone(l), id: uid('i') }; if (c.full === undefined) c.full = true; if (c.full) { c.start = 0; c.dur = 0; } return c; });
  reel.tracks.unshift({ id: uid('t'), kind: 'overlay', tpl: true, items });
  if (tpl.frame) Object.assign(reel, clone(tpl.frame));
  if (tpl.capStyle) reel.capStyle = clone(tpl.capStyle);
  reel.tplId = tpl.id;
}
function tplFromReel(r, name) {
  const items = r.tracks.filter(t => t.kind === 'overlay' && !t.hidden).flatMap(t => t.items).map(it => { const c = clone(it); if (c.full) { c.start = 0; c.dur = 0; } return c; });
  return { id: uid('T'), name, items, frame: { aspect: r.aspect, fit: r.fit, bg: r.bg, bgColor: r.bgColor, zoom: r.zoom, panX: r.panX, panY: r.panY }, capStyle: clone(r.capStyle) };
}
function renderTplLib(L, r) {
  L.append(html(`<div class="hint">القالب بيحفظ الشعار والنصوص الثابتة (اسم الشيخ، اسم البرنامج، الأوسمة)، ومقاس الإطار، وشكل الترجمة. تطبّقه على أي ريل بضغطة.</div>`));
  const cur = r && S.templates.find(t => t.id === r.tplId);
  for (const t of S.templates) {
    const d = html(`<div class="card"><div class="info"><div class="nm">${esc(t.name)}</div><div class="meta">${(t.items || t.layers || []).length} عنصر · ${t.frame?.aspect || ''}</div></div>${S.settings.defaultTpl === t.id ? '<span class="tag">افتراضي</span>' : ''}<button class="small primary" ${r ? '' : 'disabled'}>تطبيق</button></div>`);
    d.querySelector('button').onclick = () => { snapshot(true); applyTemplate(r, t); save(); refreshAll(); toast('اتطبق القالب'); };
    L.append(d);
  }
  if (!S.templates.length) L.append(html(`<div class="empty">مفيش قوالب لسه. صمّم ريل بالشعار والنصوص واحفظه هنا.</div>`));
  if (r && S.templates.length) { const b = html(`<button class="block">تطبيق «${esc((cur || S.templates[0]).name)}» على كل الريلز المختارة</button>`); b.onclick = () => { const t = cur || S.templates[0]; for (const q of S.project.reels) if (q.include) applyTemplate(q, t); save(); refreshAll(); toast('اتطبق على الريلز المختارة'); }; L.append(b); }
  if (!r) return;
  const box = html(`<div class="sect" style="margin-top:14px"><h4>حفظ تصميم الريل الحالي كقالب</h4><div class="row"><input placeholder="اسم القالب" style="flex:1"><button class="primary">حفظ</button></div></div>`);
  box.querySelector('button').onclick = async () => { const n = box.querySelector('input').value.trim() || 'قالب ' + (S.templates.length + 1); const t = tplFromReel(r, n); S.templates.push(t); if (!S.settings.defaultTpl) { S.settings.defaultTpl = t.id; saveSettings(); } r.tplId = t.id; await saveTemplates(); renderLib(); toast('اتحفظ القالب'); };
  L.append(box);
  if (cur) { const u = html(`<button class="block">تحديث «${esc(cur.name)}» بتصميم الريل ده</button>`); u.onclick = async () => { const t = tplFromReel(r, cur.name); Object.assign(cur, { items: t.items, frame: t.frame, capStyle: t.capStyle }); delete cur.layers; await saveTemplates(); toast('اتحدث القالب'); }; L.append(u); }
}
function templatesModal() {
  const body = () => !S.templates.length ? '<div class="empty">مفيش قوالب. افتح ريل ← قوالب ← احفظ التصميم.</div>' : '<div class="list">' + S.templates.map(t => `<div data-id="${t.id}"><b style="flex:1">${esc(t.name)}</b><button class="small ${S.settings.defaultTpl === t.id ? 'primary' : ''}" data-a="def">${S.settings.defaultTpl === t.id ? 'افتراضي' : 'اجعله افتراضي'}</button><button class="small" data-a="ren">${icon('pencil')}</button><button class="small danger" data-a="del">${icon('trash-2')}</button></div>`).join('') + '</div><div class="hint">القالب الافتراضي بيتحط تلقائي على أي ريل جديد.</div>';
  openModal('القوالب', body());
  const bind = () => $('#modalBody').querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
    const id = b.closest('[data-id]').dataset.id, t = S.templates.find(x => x.id === id);
    if (b.dataset.a === 'def') { S.settings.defaultTpl = S.settings.defaultTpl === id ? null : id; await saveSettings(); }
    if (b.dataset.a === 'ren') { const n = prompt('اسم القالب', t.name); if (n) t.name = n; await saveTemplates(); }
    if (b.dataset.a === 'del' && confirm('حذف القالب؟')) { S.templates = S.templates.filter(x => x !== t); if (S.settings.defaultTpl === id) S.settings.defaultTpl = null; await saveTemplates(); await saveSettings(); }
    $('#modalBody').innerHTML = body(); bind(); renderLib();
  });
  bind();
}
$('#btnTemplates').onclick = templatesModal;

/* ============================== font picker / modals ============================== */
function fontPicker(cur, onPick) {
  openModal('اختار الخط', `<div class="row"><input id="fSearch" placeholder="ابحث باسم الخط" style="flex:1"><label style="min-width:auto" class="muted">عربي فقط</label><input type="checkbox" id="fAr" checked></div><div class="row"><input id="fSample" value="بسم الله الرحمن الرحيم" style="flex:1" dir="auto"></div><div id="fList"></div>`);
  const listEl = $('#fList');
  const io = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { const f = e.target.dataset.f; ensureFont(f).then(() => { const s = e.target.querySelector('.smp'); if (s) s.style.fontFamily = `"${fontFamily(f)}"`; }); io.unobserve(e.target); } }), { root: $('#modalBody') });
  const draw = () => {
    const q = $('#fSearch').value.trim().toLowerCase(), ar = $('#fAr').checked, smp = esc($('#fSample').value || 'بسم الله'), rows = [];
    for (const fam of S.fonts) { if (ar && !fam.arabic) continue; if (q && !(fam.name.toLowerCase().includes(q) || (fam.ar || '').includes(q))) continue; for (const v of fam.v) rows.push(`<div class="fontRow ${v.f === cur ? 'sel' : ''}" data-f="${v.f}"><span class="smp">${smp}</span><span class="fn">${esc(fam.name)}${fam.v.length > 1 ? ' · ' + esc(v.s) : ''}</span></div>`); }
    io.disconnect(); listEl.innerHTML = rows.join('') || '<div class="empty">مفيش نتايج</div>';
    listEl.querySelectorAll('.fontRow').forEach(d => { io.observe(d); d.onclick = () => { closeModal(); onPick(d.dataset.f); }; });
  };
  $('#fSearch').oninput = draw; $('#fAr').onchange = draw; $('#fSample').oninput = () => listEl.querySelectorAll('.smp').forEach(s => s.textContent = $('#fSample').value);
  draw();
}
function openModal(title, h) { $('#modalTitle').textContent = title; $('#modalBody').innerHTML = h; $('#modal').hidden = false; }
function closeModal() { if (S.exporting) return; $('#modal').hidden = true; $('#modalBody').innerHTML = ''; }
$('#modalClose').onclick = closeModal; $('#modal').onclick = e => { if (e.target.id === 'modal') closeModal(); };
async function projectsModal() {
  const ps = await listProjects();
  openModal('المشاريع', `<button class="primary block" id="pNew" style="margin-bottom:12px">${icon('plus')}مشروع جديد من فيديو</button><div class="list">${ps.map(p => `<div data-id="${p.id}"><div style="flex:1;cursor:pointer" data-a="open"><b>${esc(p.name)}</b><div class="muted" style="font-size:11px">${p.reels.length} ريل · ${new Date(p.updated).toLocaleString('ar-EG')}</div></div><button class="small" data-a="open">فتح</button><button class="small danger" data-a="del">${icon('trash-2')}</button></div>`).join('') || '<div class="empty">مفيش مشاريع</div>'}</div>`);
  $('#pNew').onclick = () => pickFile('#fileVideo', newProjectFromFile);
  $('#modalBody').querySelectorAll('[data-a]').forEach(b => b.onclick = async () => {
    const id = b.closest('[data-id]').dataset.id;
    if (b.dataset.a === 'open') openProject(id);
    else if (confirm('حذف المشروع؟ (ملف الفيديو الأصلي مش هيتمسح)')) { await DB.del('proj:' + id); await DB.del('tr:' + id); if (S.project?.id === id) { S.project = null; refreshAll(); } projectsModal(); }
  });
}
$('#btnProjects').onclick = projectsModal;

/* ============================== export ============================== */
const BITRATE = { 720: 6e6, 1080: 12e6, 1440: 20e6, 2160: 40e6 }, QF = { normal: 0.7, high: 1, max: 1.6 };
let audioCodecP;
const pickAudioCodec = () => audioCodecP ||= (async () => (await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000 }).catch(() => false)) ? 'aac' : 'opus')();
async function pickVideoCodec(W, H, bitrate) {
  for (const c of ['avc', 'hevc', 'vp9', 'av1']) { try { if (await canEncodeVideo(c, { width: W, height: H, bitrate })) return c; } catch { } }
  throw new Error(`الجهاز مش بيدعم تصدير فيديو بمقاس ${W}×${H}. جرّب دقة أقل.`);
}
const safeName = s => String(s).replace(/[\\/:*?"<>|#&'%]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'reel';

async function mixAudio(reel, input, at) {
  const dur = reelDur(reel), SR = 48000, oc = new OfflineAudioContext(2, Math.max(1, Math.ceil(dur * SR)), SR);
  const master = oc.createGain(); master.connect(oc.destination); const g = master.gain; g.setValueAtTime(reel.volume, 0);
  if (reel.fadeIn > 0) { g.setValueAtTime(0, 0); g.linearRampToValueAtTime(reel.volume, reel.fadeIn); }
  if (reel.fadeOut > 0) { g.setValueAtTime(reel.volume, Math.max(0, dur - reel.fadeOut)); g.linearRampToValueAtTime(0, dur); }
  const st = clipStarts(reel);
  if (at) for (let i = 0; i < reel.clips.length; i++) {
    const c = reel.clips[i], cg = oc.createGain(); cg.gain.value = c.vol ?? 1; cg.connect(master);
    for await (const { buffer, timestamp } of new AudioBufferSink(at).buffers(Math.max(0, c.in - 0.05), c.out)) {
      const s = oc.createBufferSource(); s.buffer = buffer; s.connect(cg);
      let off = 0, when = st[i] + (timestamp - c.in); if (when < st[i]) { off = st[i] - when; when = st[i]; }
      const len = Math.min(buffer.duration - off, st[i] + (c.out - c.in) - when); if (len > 0) s.start(when, off, len);
    }
  }
  for (const tr of reel.tracks) if (tr.kind === 'audio' && !tr.hidden) for (const it of tr.items) {
    const blob = await DB.get('blob:' + it.asset); if (!blob) continue;
    const buf = await oc.decodeAudioData(await blob.arrayBuffer());
    const s = oc.createBufferSource(), gn = oc.createGain(); s.buffer = buf; s.connect(gn); gn.connect(oc.destination);
    const v = it.vol ?? 1, e = it.start + it.dur; gn.gain.setValueAtTime(v, 0);
    if (it.fadeIn) { gn.gain.setValueAtTime(0, it.start); gn.gain.linearRampToValueAtTime(v, it.start + it.fadeIn); }
    if (it.fadeOut) { gn.gain.setValueAtTime(v, Math.max(it.start, e - it.fadeOut)); gn.gain.linearRampToValueAtTime(0, e); }
    s.start(it.start, it.offset || 0, Math.max(0, Math.min(it.dur, buf.duration - (it.offset || 0))));
  }
  return oc.startRendering();
}
async function exportReel(reel, opt, onProg, ctl) {
  const { W, H } = outDims(reel.aspect, opt.res), dur = reelDur(reel);
  const name = safeName(`${S.project.name} - ${reel.name}`) + '.mp4';
  await Promise.all(reel.tracks.flatMap(t => t.items).map(it => it.type === 'image' ? ensureImg(it.asset) : ensureFont(it.font)));
  await ensureFont(reel.capStyle?.font); await document.fonts.ready;
  const input = new Input({ source: new BlobSource(S.file), formats: ALL_FORMATS });
  const vt = await input.getPrimaryVideoTrack(), at = await input.getPrimaryAudioTrack();
  if (!vt) throw new Error('مفيش فيديو في الملف');
  let fps = opt.fps; if (!fps) { try { fps = Math.round((await vt.computePacketStats(120)).averagePacketRate); } catch { } fps = clamp(fps || 30, 20, 60); }
  let writer;
  const output = new Output({ format: new Mp4OutputFormat(), target: new StreamTarget(new WritableStream({ write: async c => { writer ||= await Host.openWriter(name); return writer.write(c.position, c.data); } }), { chunked: true, chunkSize: 4 * 1024 * 1024 }) });
  const canvas = document.createElement('canvas'); canvas.width = W; canvas.height = H; const ctx = canvas.getContext('2d', { alpha: false });
  const vbr = Math.round((BITRATE[opt.res] || 12e6) * (QF[opt.quality] || 1) * (fps > 40 ? 1.4 : 1));
  const vcodec = await pickVideoCodec(W, H, vbr);
  const vsrc = new CanvasSource(canvas, { codec: vcodec, bitrate: vbr, keyFrameInterval: 2 });
  output.addVideoTrack(vsrc, { frameRate: fps });
  let asrc = null; if (at || reel.tracks.some(t => t.kind === 'audio')) { asrc = new AudioBufferSource({ codec: await pickAudioCodec(), bitrate: 192000 }); output.addAudioTrack(asrc); }
  await output.start();
  ctl.cancel = () => { ctl.stopped = true; };
  if (asrc) { onProg(0.01); const mixed = await mixAudio(reel, input, at); await asrc.add(mixed); asrc.close(); }
  const st = clipStarts(reel), total = Math.max(1, Math.round(dur * fps)), sink = new VideoSampleSink(vt);
  let k = 0;
  for (let i = 0; i < reel.clips.length && !ctl.stopped; i++) {
    const c = reel.clips[i], it = sink.samples(Math.max(0, c.in - 0.5), c.out + 0.1)[Symbol.asyncIterator]();
    let cur = null, nxt = (await it.next()).value || null;
    const kEnd = Math.min(total, Math.round((st[i] + c.out - c.in) * fps));
    for (; k < kEnd && !ctl.stopped; k++) {
      const T = k / fps, srcT = c.in + (T - st[i]);
      while (nxt && nxt.timestamp <= srcT + 1e-4) { cur?.close(); cur = nxt; nxt = (await it.next()).value || null; }
      if (!cur && nxt) { cur = nxt; nxt = (await it.next()).value || null; }
      const smp = cur;
      renderReel(ctx, W, H, (cx, dx, dy, dw, dh) => smp && smp.draw(cx, dx, dy, dw, dh), smp?.displayWidth || 0, smp?.displayHeight || 0, reel, T, null);
      await vsrc.add(T, 1 / fps);
      if (k % 5 === 0) onProg(k / total);
    }
    cur?.close(); nxt?.close(); await it.return?.();
  }
  if (ctl.stopped) { await output.cancel(); if (writer) await writer.close(); throw new Error('اتلغى'); }
  vsrc.close(); await output.finalize(); const path = writer ? await writer.close() : name;
  return { name, path, W, H, fps, vcodec };
}
function exportModal() {
  if (!S.project?.reels.length) return toast('مفيش ريلز للتصدير');
  if (!S.file) return toast('اختار ملف الحلقة الأول');
  const st = S.settings;
  openModal('تصدير الريلز', `
    <div class="row"><label>الدقة</label><div class="seg" id="xRes">${[[720, '720p'], [1080, '1080p'], [1440, '2K'], [2160, '4K']].map(([v, t]) => `<button data-v="${v}" class="${st.res == v ? 'on' : ''}">${t}</button>`).join('')}</div></div>
    <div class="row"><label>الفريمات</label><div class="seg" id="xFps">${[[0, 'زي الأصل'], [24, '24'], [30, '30'], [60, '60']].map(([v, t]) => `<button data-v="${v}" class="${st.fps == v ? 'on' : ''}">${t}</button>`).join('')}</div></div>
    <div class="row"><label>الجودة</label><div class="seg" id="xQ">${[['normal', 'حجم أصغر'], ['high', 'عالية'], ['max', 'أعلى جودة']].map(([v, t]) => `<button data-v="${v}" class="${st.quality == v ? 'on' : ''}">${t}</button>`).join('')}</div></div>
    <div class="row" style="margin-top:14px"><b style="flex:1">الريلز (${S.project.reels.length})</b><button class="small ghost" id="xAll">تحديد الكل</button><button class="small ghost" id="xNone">إلغاء التحديد</button></div>
    <div class="list" id="xList">${S.project.reels.map((r, i) => `<div><input type="checkbox" data-id="${r.id}" ${r.include ? 'checked' : ''}><span style="width:4px;height:22px;border-radius:2px;background:${COLORS[i % COLORS.length]}"></span><span style="flex:1">${esc(r.name)} <span class="muted mono">${fmt(reelDur(r))}</span></span><div class="prog"><i id="pg_${r.id}"></i></div><span id="ps_${r.id}" class="muted" style="min-width:56px;font-size:11px"></span></div>`).join('')}</div>
    <div class="row"><button class="primary" id="xGo" style="flex:1">${icon('download')}ابدأ التصدير</button><button id="xCancel" hidden>إيقاف</button><button id="xOpen" ${Host.kind === 'win' ? '' : 'hidden'}>${icon('folder-open')}فتح المجلد</button></div>
    <div class="hint" id="xMsg">${Host.kind === 'win' ? 'هيتحفظوا في: ' + esc(Host.outDir || '') : Host.kind === 'android' ? 'هيتحفظوا في: Movies/ReelCutter (هتلاقيهم في الاستوديو)' : ''}</div>`);
  const seg = (id, key, num) => $('#' + id).querySelectorAll('button').forEach(b => b.onclick = () => { st[key] = num ? +b.dataset.v : b.dataset.v; $('#' + id).querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); saveSettings(); });
  seg('xRes', 'res', 1); seg('xFps', 'fps', 1); seg('xQ', 'quality', 0);
  $('#xAll').onclick = () => $('#xList').querySelectorAll('input').forEach(c => c.checked = true);
  $('#xNone').onclick = () => $('#xList').querySelectorAll('input').forEach(c => c.checked = false);
  $('#xOpen').onclick = () => Host.reveal();
  const ctl = { stop: false };
  $('#xCancel').onclick = () => { ctl.stop = true; ctl.cancel?.(); };
  $('#xGo').onclick = async () => {
    const ids = [...$('#xList').querySelectorAll('input:checked')].map(c => c.dataset.id);
    if (!ids.length) return toast('اختار ريل واحد على الأقل');
    vid.pause(); S.exporting = true; Host.keepAwake(true); $('#xGo').disabled = true; $('#xCancel').hidden = false;
    let ok = 0, fail = 0; const t0 = performance.now(); window.__exportDone = null;
    for (const id of ids) {
      if (ctl.stop) break;
      const r = S.project.reels.find(x => x.id === id), pg = $('#pg_' + id), ps = $('#ps_' + id); ps.textContent = 'جاري...';
      const c1 = { stopped: false }; ctl.cancel = () => c1.cancel?.();
      try {
        const res = await exportReel(r, { ...st }, p => { pg.style.width = (p * 100).toFixed(1) + '%'; ps.textContent = Math.round(p * 100) + '%'; }, c1);
        pg.style.width = '100%'; ps.textContent = 'تم'; ok++; (window.__lastExports ||= []).push(res);
      } catch (e) { console.error(e); fail++; ps.textContent = ctl.stop ? 'اتوقف' : 'فشل'; ps.title = String(e?.message || e); if (!ctl.stop) toast('خطأ في ' + r.name + ': ' + (e?.message || e), 6000); }
    }
    S.exporting = false; Host.keepAwake(false); $('#xGo').disabled = false; $('#xCancel').hidden = true;
    $('#xMsg').textContent = `خلص: ${ok} ريل${fail ? ' · ' + fail + ' فشل' : ''} في ${Math.round((performance.now() - t0) / 1000)} ثانية. ` + (Host.kind === 'win' ? Host.outDir || '' : Host.kind === 'android' ? 'Movies/ReelCutter' : '');
    window.__exportDone = { ok, fail };
  };
}
$('#btnExport').onclick = exportModal;

/* ============================== boot ============================== */
async function boot() {
  await initHost();
  try { S.fonts = await (await fetch('fonts/fonts.json')).json(); } catch { S.fonts = []; }
  for (const fam of S.fonts) for (const v of fam.v) S.fontByFile[v.f] = { fam, v };
  S.settings = { ...S.settings, ...(await DB.get('settings') || {}) };
  S.templates = await DB.get('templates') || [];
  const last = await DB.get('lastProject');
  if (last) { const p = await DB.get('proj:' + last); if (p) { S.project = migrateProject(p); S.transcript = await DB.get('tr:' + last) || { words: [], ranges: [] }; } }
  if (S.fonts[0]) ensureFont(S.fonts[0].v[0].f);
  setMode('episode');
  window.RC = { S, newProjectFromFile, exportReel, buildCaptions, relayoutCaptions, transcribe, decodeMono16k, applyTemplate, tplFromReel, save, setMode, selectReel, setT, refreshAll, asrCall };
}
boot();
