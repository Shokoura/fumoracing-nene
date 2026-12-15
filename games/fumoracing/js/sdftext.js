// TextMeshPro text drawn the way the game draws it: from its own SDF font atlases, glyph tables and materials
// (tools/export_sdf.py), through TMP's layout (TMP_Text.GenerateTextMesh: rich text, word wrapping, auto size,
// alignment, kerning, mono spacing) and glyph quads, and ports of its shaders: "TextMeshPro/Distance Field"
// (face, outline, underlay, glow) and "TextMeshPro/Mobile/Distance Field", in Unity's linear colour space.
// One shared WebGL canvas draws a text, and the text node shows a 2D canvas copy of it, redrawn when the text,
// its colours or its size or place on the screen change. Without WebGL the texts stay CSS text (ui.js).
const BASE = 'assets/ui/';
const FONTS = {};          // key -> { d (json), glyphs: Map(unicode -> glyph), kern: Map, pad, mobile, prog }
const IMGS = {};           // atlas file -> { ready, img, tex } (the three Alphakind assets share one atlas)
const LIVE = new Set();    // SdfText instances
let gl = null, glc = null, glFailed = false, lost = false, vbuf = null, ibuf = null;

function loadImage(file) {
  if (IMGS[file]) return IMGS[file].ready;
  const e = IMGS[file] = {};
  e.ready = new Promise((res, rej) => {
    const im = new Image(); im.onload = () => { e.img = im; res(im); }; im.onerror = () => rej(new Error(file)); im.src = BASE + file;
  });
  return e.ready;
}
/** loads sdf_<key>.json and its atlas */
export function loadSdfFont(key) {
  if (FONTS[key]) return FONTS[key].ready;
  const f = FONTS[key] = {};
  f.ready = fetch(`${BASE}sdf_${key}.json`).then((r) => { if (!r.ok) throw new Error(`sdf_${key}.json ${r.status}`); return r.json(); })
    .then((d) => loadImage(d.img).then(() => {
      f.glyphs = new Map(Object.entries(d.glyphs).map(([k, v]) => [+k, v]));
      f.kern = new Map((d.kern || []).map((k) => [k[0] * 65536 + k[1], k]));
      f.mobile = /Mobile/.test(d.mat.shader || '');
      f.pad = tmpPadding(d.mat.f, d.mat.kw);
      f.d = d;
      return f;
    }));
  return f.ready;
}
/** true once the font is loaded and WebGL works */
export const sdfAvailable = (key) => !!(FONTS[key] && FONTS[key].d && initGL());

// ShaderUtilities.GetPadding(material, enableExtraPadding: false, isBold: false): how far the glyph quads reach
// past the glyph (atlas texels), for the outline, glow and underlay
function tmpPadding(f, kw) {
  const A = f._ScaleRatioA ?? 1, B = f._ScaleRatioB ?? 1, C = f._ScaleRatioC ?? 1;
  const dil = (f._FaceDilate || 0) * A;
  let u = (f._OutlineWidth || 0) * A + (f._OutlineSoftness || 0) * A + dil;
  if (kw.includes('GLOW_ON')) u = Math.max(u, dil + (f._GlowOffset || 0) * B + (f._GlowOuter || 0) * B);
  let p = [u, u, u, u];
  if (kw.includes('UNDERLAY_ON') || kw.includes('UNDERLAY_INNER')) {
    const ox = (f._UnderlayOffsetX || 0) * C, oy = (f._UnderlayOffsetY || 0) * C, e = dil + ((f._UnderlayDilate || 0) + (f._UnderlaySoftness || 0)) * C;
    p = [Math.max(u, e - ox), Math.max(u, e - oy), Math.max(u, e + ox), Math.max(u, e + oy)];
  }
  return Math.max(...p.map((x) => Math.min(x, 1))) * (f._GradientScale || 5) + 1.25;
}

// ------------------------------------------------------------------ rich text
// TMP's named colours (Color.yellow is Unity's (1, 0.92, 0.016))
const NAMED = {
  red: [1, 0, 0, 1], lightblue: [173 / 255, 216 / 255, 230 / 255, 1], blue: [0, 0, 1, 1], grey: [128 / 255, 128 / 255, 128 / 255, 1],
  black: [0, 0, 0, 1], green: [0, 1, 0, 1], white: [1, 1, 1, 1], orange: [1, 128 / 255, 0, 1], purple: [160 / 255, 32 / 255, 240 / 255, 1],
  yellow: [1, 235 / 255, 4 / 255, 1],
};
function hexColor(v) {
  const h = v.replace(/^#/, ''), p = (s) => parseInt(s, 16) / 255;
  if (/^[0-9a-f]{3,4}$/i.test(h)) { const c = [...h].map((x) => p(x + x)); if (c.length === 3) c.push(1); return c; }
  if (/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) return [p(h.slice(0, 2)), p(h.slice(2, 4)), p(h.slice(4, 6)), h.length === 8 ? p(h.slice(6, 8)) : 1];
  return null;
}
/**
 * The text as characters: { c (code point), col (a <color> tag's colour), ms (a <mspace> tag's spacing: { v, em }) }.
 * The tags these texts use are <color>, <mspace> and <br>; other tags are dropped. A carriage return is dropped
 * (TMP moves the pen back to the line's start, which these texts do only before a line feed).
 */
function parseText(src, plain, st) {
  const out = [], col = [], ms = [];
  const caseOf = st & 16 ? (s) => s.toUpperCase() : st & 8 ? (s) => s.toLowerCase() : (s) => s;
  const add = (s) => {
    for (const ch of caseOf(s)) {
      const c = ch.codePointAt(0); if (c === 13) continue;
      out.push({ c, col: col.length ? col[col.length - 1] : null, ms: ms.length ? ms[ms.length - 1] : null });
    }
  };
  if (plain) { add(src); return out; }
  const re = /<(\/?)([a-z-]+)(?:=([^>]*))?>/gi; let i = 0, m;
  while ((m = re.exec(src))) {
    add(src.slice(i, m.index)); i = re.lastIndex;
    const close = !!m[1], tag = m[2].toLowerCase(), v = (m[3] || '').trim().replace(/^"|"$/g, '');
    if (tag === 'br') add('\n');
    else if (tag === 'color') { if (close) col.pop(); else { const c = NAMED[v.toLowerCase()] || hexColor(v); if (c) col.push(c); } }
    else if (tag === 'mspace') { if (close) ms.length = 0; else ms.push({ v: parseFloat(v) || 0, em: /em$/i.test(v) }); }
  }
  add(src.slice(i));
  return out;
}

// ------------------------------------------------------------------ layout (TMP_Text.GenerateTextMesh)
// char.IsWhiteSpace; TMP's visible characters; where TMP may wrap a line (after these)
const isWS = (c) => (c >= 9 && c <= 13) || c === 32 || c === 0x85 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000;
const isVisible = (c) => !isWS(c) && c !== 0x200b && c !== 0xad && c !== 3;
const canBreak = (c) => (isWS(c) || c === 0x200b || c === 0x2d || c === 0xad) && c !== 0xa0 && c !== 0x2007 && c !== 0x2011 && c !== 0x202f && c !== 0x2060;
const isLineFeed = (c) => c === 10 || c === 11 || c === 0x2028 || c === 0x2029;

/**
 * TMP's lines at font size sz in a W x H text area: per line its glyphs ({ g, x (the pen), y (kerning), gs (scale), col }),
 * its advance (maxAdvance, for the alignment), its widest point (the preferred width) and its character count.
 * With `strict` (auto size above its minimum) it returns null where TMP shrinks the text: a line that cannot be
 * wrapped, or a text taller than the area.
 */
function typeset(f, items, sz, W, H, o, strict) {
  const { face, style } = f.d, s = (sz / face.pt) * face.scale, em = sz * 0.01;
  const L = face.lh * s + o.ls * em, th = (face.asc - face.desc) * s, bs = o.bold ? style.bs : 0;
  const lines = [];
  for (let i = 0; ;) {
    const li = lines.length, ln = { gl: [], adv: 0, tw: 0, n: 0 };
    let pen = 0, brk = -1, bGl = 0, bAdv = 0, bTw = 0, next = items.length, lf = false, j = i;
    for (; j < items.length; j++) {
      const it = items[j], c = it.c;
      if (isLineFeed(c)) { next = j + 1; lf = true; break; }
      const g = f.glyphs.get(c) || f.glyphs.get(32), gs = s * (g ? g[9] : 1);
      // kerning: this glyph's adjustments as the first of a pair (with the next character) and as the second
      let kx = 0, ky = 0, ka = 0, cs = o.cs;
      if (f.kern.size) {
        const a = items[j + 1] && f.kern.get(c * 65536 + items[j + 1].c), b = j > 0 && f.kern.get(items[j - 1].c * 65536 + c);
        if (a) { kx += a[2]; ky += a[3]; ka += a[4]; if (a[8] & 0x100) cs = 0; }
        if (b) { kx += b[5]; ky += b[6]; ka += b[7]; if (b[8] & 0x100) cs = 0; }
      }
      // <mspace>: every character takes the same advance, its glyph centred in it
      const msv = it.ms ? (it.ms.em ? it.ms.v * sz : it.ms.v) : 0;
      const mono = msv && g ? msv / 2 - (g[4] / 2 + g[6]) * gs : 0;
      const x = pen + mono, vis = !!g && isVisible(c);
      if (vis) {
        const tw = Math.abs(x) + g[8] * gs;
        if (tw > W + 1e-4) {
          if (o.wrap && j > i) {
            if (brk >= i) { ln.gl.length = bGl; ln.adv = bAdv; ln.tw = bTw; next = brk + 1; break; }   // at the last space or hyphen
            if (strict) return null;
            next = j; break;                                                                          // a word longer than the line
          }
          if (strict) return null;
        }
        if (strict && th + li * L > H + 1e-4) return null;
        ln.gl.push({ g, x: x + kx * gs, y: ky * gs, gs, col: it.col });
        ln.tw = Math.max(ln.tw, tw);
      }
      pen = msv ? x + msv - mono + (style.ns + cs) * em : x + (g ? (g[8] + ka) * gs : 0) + (style.ns + cs + bs) * em;
      if (vis) ln.adv = pen - (o.cs + style.ns) * em;
      if (o.wrap && canBreak(c)) { brk = j; bGl = ln.gl.length; bAdv = ln.adv; bTw = ln.tw; }
    }
    ln.n = (lf ? next : Math.min(next, j)) - i;
    lines.push(ln);
    if (next >= items.length && !lf) break;
    i = next;
  }
  return { lines, s, L, sz };
}
/**
 * TMP auto size: from the text's font size, halving the step between the largest size known to fit and the smallest
 * known not to, on a grid of 0.05, until they are 0.05 apart (TMP_Text.GenerateTextMesh's shrink and grow steps)
 */
function autoSize(f, items, W, H, o, [min, max], start) {
  let size = Math.min(max, Math.max(min, start)), lo = min, hi = max, ts = null;
  for (let it = 0; it < 100; it++) {
    ts = typeset(f, items, size, W, H, o, size > min);
    if (!ts) { hi = size; size = Math.max(Math.floor((size - Math.max((size - lo) / 2, 0.05)) * 20 + 0.5) / 20, min); continue; }
    if (hi - lo > 0.051 && size < max) { lo = size; size = Math.min(Math.floor((size + Math.max((hi - size) / 2, 0.05)) * 20 + 0.5) / 20, max); continue; }
    return ts;
  }
  return ts || typeset(f, items, min, W, H, o, false);
}
/**
 * The glyph quads of a typeset text in its W x H area (canvas units, y down from the area's top-left): positions,
 * italic shear, atlas uvs (texel rows from the bottom: the atlas is uploaded flipped) and the corners' colours
 */
function quads(f, ts, W, H, ha, va, o, cols) {
  const { face, atlas, style, mat } = f.d, { s, L, lines } = ts;
  const GS = mat.f._GradientScale || 5, sp = ((o.bold ? style.b : style.n) / 4) * GS * (mat.f._ScaleRatioA ?? 1), pad = Math.min(f.pad, GS - sp);
  const shear = o.italic ? style.it * 0.01 : 0;
  // the last line that holds a character (a final line feed's empty line does not count)
  let last = lines.length - 1; while (last > 0 && !lines[last].n) last--;
  let b0;   // the first line's baseline
  if (va === 256) b0 = face.asc * s;                                         // top
  else if (va === 1024) b0 = H + face.desc * s - last * L;                   // bottom
  else if (va === 2048) b0 = H / 2;                                          // baseline
  else if (va === 8192) b0 = H / 2 + (face.cap * s) / 2;                     // capline: the first line's capitals centred
  else if (va === 4096) {                                                    // geometry: the glyphs' bounds centred
    let t = -Infinity, b = Infinity;
    lines.forEach((ln, k) => { for (const p of ln.gl) { t = Math.max(t, p.g[7] * p.gs + p.y - k * L); b = Math.min(b, (p.g[7] - p.g[5]) * p.gs + p.y - k * L); } });
    b0 = t > b ? H / 2 + (t + b) / 2 : H / 2;
  } else b0 = H / 2 + ((face.asc + face.desc) * s - last * L) / 2;         // middle
  const out = [];
  lines.forEach((ln, k) => {
    let lx = 0;
    if (ha === 2) lx = (W - ln.adv) / 2;
    else if (ha === 4) lx = W - ln.adv;
    else if (ha === 32 && ln.gl.length) {
      let l = Infinity, r = -Infinity; for (const p of ln.gl) { l = Math.min(l, p.x + p.g[6] * p.gs); r = Math.max(r, p.x + (p.g[6] + p.g[4]) * p.gs); }
      lx = W / 2 - (l + r) / 2;
    }
    const yb = b0 + k * L;
    for (const p of ln.gl) {
      const g = p.g; if (!(g[2] > 0 && g[3] > 0)) continue;
      // (the style padding widens the quad and its uvs, but not the quad's height: TMP squeezes bold glyphs)
      const gs = p.gs, x0 = lx + p.x + (g[6] - pad - sp) * gs, x1 = x0 + (g[4] + 2 * (pad + sp)) * gs;
      const y0 = yb - p.y - (g[7] + pad) * gs, y1 = y0 + (g[5] + 2 * pad) * gs;
      out.push({
        x0, x1, y0, y1, st: shear * (g[7] + pad + sp) * gs, sb: shear * (g[7] - g[5] - pad - sp) * gs,
        u0: (g[0] - pad - sp) / atlas[0], u1: (g[0] + g[2] + pad + sp) / atlas[0], v0: (g[1] + g[3] + pad + sp) / atlas[1], v1: (g[1] - pad - sp) / atlas[1],
        c: p.col ? cols.tag(p.col) : cols.g,
      });
    }
  });
  return out;
}
/** TMP's preferred size (TMP_Text.GetPreferredWidth / Height): the unwrapped text at its largest size, plus the margins */
function preferred(f, items, tx) {
  const o = textOpts(tx), m = tx.m || [0, 0, 0, 0];
  const ts = typeset(f, items, tx.auto ? tx.auto[1] : tx.sz, Infinity, Infinity, { ...o, wrap: false }, false);
  let w = 0; for (const ln of ts.lines) w = Math.max(w, ln.tw);
  let last = ts.lines.length - 1; while (last > 0 && !ts.lines[last].n) last--;
  const { face } = f.d, h = (face.asc - face.desc) * ts.s + last * ts.L;
  const up = (x) => Math.floor(x * 100 + 1) / 100;
  return [up(w + Math.max(0, m[0]) + Math.max(0, m[2])), up(h + Math.max(0, m[1]) + Math.max(0, m[3]))];
}
const textOpts = (tx) => ({ cs: tx.cs || 0, ls: tx.ls || 0, bold: !!((tx.st || 0) & 1), italic: !!((tx.st || 0) & 2), wrap: !tx.nowrap });

// ------------------------------------------------------------------ the shaders
const VS = `attribute vec2 p; attribute vec2 uv; attribute vec4 col;
uniform vec2 res;
varying vec2 vUV; varying vec4 vCol;
void main() { vUV = uv; vCol = col; gl_Position = vec4(p.x / res.x * 2.0 - 1.0, 1.0 - p.y / res.y * 2.0, 0.0, 1.0); }`;
const FS = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D tex;
uniform float scale, weight, olW, soft;
uniform vec4 faceC, olC;
uniform vec4 ulC; uniform vec2 ulOff; uniform float ulDil, ulSoft;
uniform vec4 glC; uniform float glOff, glIn, glOut, glPow;
varying vec2 vUV; varying vec4 vCol;
vec3 toSrgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  float c = texture2D(tex, vUV).r;
#ifdef MOBILE
  // TMP_SDF-Mobile.shader
  float s2 = scale / (1.0 + soft * scale);
  float bias = (0.5 - weight) * s2 - 0.5, outline = olW * 0.5 * s2;
  float op = vCol.a;
#ifdef UNDERLAY_ON
  op = 1.0;
#endif
  vec4 fc = vec4(vCol.rgb, op) * faceC; fc.rgb *= fc.a;
  vec4 oc = olC; oc.a *= op; oc.rgb *= oc.a; oc = mix(fc, oc, sqrt(min(1.0, outline * 2.0)));
  float d = c * s2;
  vec4 face = fc * clamp(d - bias, 0.0, 1.0);
#ifdef OUTLINE_ON
  face = mix(oc, fc, clamp(d - (bias + outline), 0.0, 1.0));
  face *= clamp(d - (bias - outline), 0.0, 1.0);
#endif
#ifdef UNDERLAY_ON
  float lS = scale / (1.0 + ulSoft * scale);
  float lB = (0.5 - weight) * lS - 0.5 - ulDil * 0.5 * lS;
  face += vec4(ulC.rgb * ulC.a, ulC.a) * clamp(texture2D(tex, vUV + ulOff).r * lS - lB, 0.0, 1.0) * (1.0 - face.a);
  face *= vCol.a;
#endif
#else
  // TMP_SDF.shader
  float bias = (0.5 - weight) + 0.5 / scale;
  float sd = (bias - c) * scale;
  float outline = olW * scale, softness = soft * scale;
  vec4 face = faceC; face.rgb *= vCol.rgb;
  vec4 oc = olC;
  // GetColor
  float faceAlpha = 1.0 - clamp((sd - outline * 0.5 + softness * 0.5) / (1.0 + softness), 0.0, 1.0);
  float olAlpha = clamp(sd + outline * 0.5, 0.0, 1.0) * sqrt(min(1.0, outline));
  face.rgb *= face.a; oc.rgb *= oc.a;
  face = mix(face, oc, olAlpha) * faceAlpha;
#ifdef UNDERLAY_ON
  float bScale = scale / (1.0 + ulSoft * scale);
  float bBias = (0.5 - weight) * bScale - 0.5 - ulDil * 0.5 * bScale;
  float d = texture2D(tex, vUV + ulOff).r * bScale;
  vec4 uc = ulC; uc.rgb *= uc.a;
  face += uc * clamp(d - bBias, 0.0, 1.0) * (1.0 - face.a);
#endif
#ifdef GLOW_ON
  float g = sd - glOff * 0.5 * scale;
  float t = mix(glIn, glOut, step(0.0, g)) * 0.5 * scale;
  g = 1.0 - pow(clamp(abs(g / (1.0 + t)), 0.0, 1.0), glPow);
  g *= sqrt(min(1.0, t));
  face.rgb += glC.rgb * clamp(glC.a * g * 2.0, 0.0, 1.0);
#endif
  face *= vCol.a;
#endif
  // to sRGB, premultiplied; the alpha remapped so that the page's sRGB blending of the edges matches Unity's
  // linear blending (exactly for the black outline's rim; see linAlpha in ui.js)
  float a = clamp(face.a, 0.0, 1.0);
  vec3 rgb = toSrgb(a > 0.0 ? clamp(face.rgb / a, 0.0, 1.0) : vec3(0.0));
  float L = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  float a2 = mix(1.0 - pow(1.0 - a, 1.0 / 2.2), pow(a, 1.0 / 2.2), L);
  gl_FragColor = vec4(rgb * a2, a2);
}`;
const lin = (v) => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));
const linC = (c) => [lin(c[0]), lin(c[1]), lin(c[2]), c[3]];

function initGL() {
  if (gl) return !lost; if (glFailed) return false;
  try {
    glc = document.createElement('canvas'); glc.width = glc.height = 256;
    gl = glc.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: false });
  } catch (e) { gl = null; }
  if (!gl) { glFailed = true; return false; }
  glc.addEventListener('webglcontextlost', (e) => { e.preventDefault(); lost = true; });
  glc.addEventListener('webglcontextrestored', () => {
    lost = false; vbuf = ibuf = null; for (const k in FONTS) FONTS[k].prog = null; for (const k in IMGS) IMGS[k].tex = null;
    for (const t of LIVE) t.dirty = true;
  });
  return true;
}
function compile(type, src) {
  const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error('sdf shader: ' + gl.getShaderInfoLog(sh));
  return sh;
}
function program(f) {
  if (f.prog) return f.prog;
  const kw = f.d.mat.kw, defs = kw.filter((k) => ['GLOW_ON', 'UNDERLAY_ON', 'OUTLINE_ON'].includes(k)).concat(f.mobile ? ['MOBILE'] : []).map((k) => `#define ${k}\n`).join('');
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl.VERTEX_SHADER, VS)); gl.attachShader(p, compile(gl.FRAGMENT_SHADER, defs + FS));
  gl.bindAttribLocation(p, 0, 'p'); gl.bindAttribLocation(p, 1, 'uv'); gl.bindAttribLocation(p, 2, 'col');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('sdf program: ' + gl.getProgramInfoLog(p));
  const u = {}; for (const n of ['res', 'tex', 'scale', 'weight', 'olW', 'soft', 'faceC', 'olC', 'ulC', 'ulOff', 'ulDil', 'ulSoft', 'glC', 'glOff', 'glIn', 'glOut', 'glPow']) u[n] = gl.getUniformLocation(p, n);
  gl.useProgram(p);
  // the material (Unity hands non-HDR colours to the shader in linear space; the glow colour is HDR and is used as stored)
  const m = f.d.mat.f, c = f.d.mat.c, A = m._ScaleRatioA ?? 1, B = m._ScaleRatioB ?? 1, C = m._ScaleRatioC ?? 1, GS = m._GradientScale || 5;
  gl.uniform1i(u.tex, 0);
  gl.uniform1f(u.olW, (m._OutlineWidth || 0) * A); gl.uniform1f(u.soft, (m._OutlineSoftness || 0) * A);
  gl.uniform4fv(u.faceC, linC(c._FaceColor || [1, 1, 1, 1])); gl.uniform4fv(u.olC, linC(c._OutlineColor || [0, 0, 0, 1]));
  gl.uniform4fv(u.ulC, linC(c._UnderlayColor || [0, 0, 0, 0.5]));
  gl.uniform2f(u.ulOff, (-(m._UnderlayOffsetX || 0) * C * GS) / (m._TextureWidth || f.d.atlas[0]), (-(m._UnderlayOffsetY || 0) * C * GS) / (m._TextureHeight || f.d.atlas[1]));
  gl.uniform1f(u.ulDil, (m._UnderlayDilate || 0) * C); gl.uniform1f(u.ulSoft, (m._UnderlaySoftness || 0) * C);
  gl.uniform4fv(u.glC, c._GlowColor || [0, 1, 0, 0.5]);
  gl.uniform1f(u.glOff, (m._GlowOffset || 0) * B); gl.uniform1f(u.glIn, m._GlowInner || 0); gl.uniform1f(u.glOut, (m._GlowOuter || 0) * B); gl.uniform1f(u.glPow, m._GlowPower ?? 0.75);
  return (f.prog = { p, u });
}
function texture(f) {
  const e = IMGS[f.d.img]; if (e.tex) return e.tex;
  const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, e.img);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return (e.tex = t);
}
/** draws the quads (canvas units; Kx, Ky device px each) into the shared canvas and copies them into ctx */
function render(f, qs, Kx, Ky, W, H, scale, weight, ctx) {
  if (glc.width < W || glc.height < H) { glc.width = Math.max(glc.width, W); glc.height = Math.max(glc.height, H); }
  const { p, u } = program(f);
  gl.useProgram(p);
  gl.viewport(0, glc.height - H, W, H);
  gl.enable(gl.SCISSOR_TEST); gl.scissor(0, glc.height - H, W, H);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);   // TMP: Blend One OneMinusSrcAlpha
  gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture(f));
  gl.uniform2f(u.res, W, H); gl.uniform1f(u.scale, scale); gl.uniform1f(u.weight, weight);
  const n = Math.min(qs.length, 16383), v = new Float32Array(n * 32), idx = new Uint16Array(n * 6);
  for (let i = 0; i < n; i++) {
    const q = qs[i], c = q.c;
    // BL, TL, TR, BR like TMP, with the gradient's corners (TL, TR, BL, BR)
    const P = [[q.x0 + q.sb, q.y1, q.u0, q.v1, c[2]], [q.x0 + q.st, q.y0, q.u0, q.v0, c[0]], [q.x1 + q.st, q.y0, q.u1, q.v0, c[1]], [q.x1 + q.sb, q.y1, q.u1, q.v1, c[3]]];
    P.forEach(([x, y, uu, vv, cc], j) => { v.set([x * Kx, y * Ky, uu, vv, cc[0], cc[1], cc[2], cc[3]], (i * 4 + j) * 8); });
    idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 3, i * 4], i * 6);
  }
  if (!vbuf) { vbuf = gl.createBuffer(); ibuf = gl.createBuffer(); }
  gl.bindBuffer(gl.ARRAY_BUFFER, vbuf); gl.bufferData(gl.ARRAY_BUFFER, v, gl.DYNAMIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 32, 0);
  gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 32, 8);
  gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 32, 16);
  gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_SHORT, 0);
  ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(glc, 0, 0, W, H, 0, 0, W, H);
}

/**
 * Where a canvas lands under scaled elements. ch: the elements between the page and the text that scale it, outermost
 * first ({sx, sy, vx, vy (the pivot, as in Unity), r: the screen rect}), r: the text area's screen rect. Chrome lays
 * out in device px and rounds the layout offset of each scaled element in its parent's space, and of the canvas in the
 * innermost one, to whole px (dropping the fraction), so a canvas counter-scaled to the screen's pixels and put at a
 * whole layout px is placed by a translate that makes up the rest (one axis: 0 across, 1 down). Returns the canvas's
 * offset from the text area and the translate, in the innermost element's layout px, and that element's total scale.
 */
function snapAxis(ch, ax, dpr, X0, r) {
  const lo = ax ? 'top' : 'left', size = ax ? 'height' : 'width';
  let F0 = 0, Fs = 1, plo = 0, pS = 1;   // the parent's space: snapped (screen = F0 + Fs * u) and as laid out (plo + pS * u)
  for (const e of ch) {
    const S = ax ? e.sy : e.sx, v = ax ? 1 - e.vy : e.vx, Sc = pS * S;
    const O = v * e.r[size] * dpr / Sc;                                                // the transform origin
    const P = Math.round(((e.r[lo] * dpr - plo) / pS - O * (1 - S)) * 64) / 64;     // its box (layout units are 1/64 px)
    F0 += Fs * (Math.sign(P) * Math.round(Math.abs(P)) + O * (1 - S)); Fs *= S;
    plo = e.r[lo] * dpr; pS = Sc;
  }
  const ut = (r[lo] * dpr - plo) / pS, m = Math.round(ut);
  return { off: m - ut, tr: (X0 - F0) / Fs - m, S: Fs };
}

// ------------------------------------------------------------------ a text node's SDF text
/**
 * The node supplies `txt` (t, sz, auto, ha, va, cs, ls, st, c, g, m, nowrap, plain), `t` (its text area element),
 * `shown()`, `screenScale()` ([x, y] CSS px per local unit), `turned()` and `scaleChain()` (see snapAxis; null when
 * a scale is mirrored)
 */
export class SdfText {
  constructor(node, key) {
    this.node = node; this.f = FONTS[key]; this.dirty = true; this.content = true; this.items = null; this.K = [0, 0]; this.off = false;
    this.rx = this.ry = 0; this.was = false; this.phase = LIVE.size % 10; this.frames = 0;
    this.cv = document.createElement('canvas'); this.cv.className = 'usdf'; this.cv.setAttribute('aria-hidden', 'true');
    this.cv.width = this.cv.height = 0; this.cv.sdf = this;   // (for tests)
    this.ctx = this.cv.getContext('2d');
    node.t.append(this.cv);
    LIVE.add(this);
  }
  dispose() { LIVE.delete(this); this.cv.remove(); }
  /** the text changed (not only its colours) */
  changed() { this.dirty = this.content = true; }
  parsed() {
    if (!this.items || this.content) { const tx = this.node.txt; this.items = parseText(String(tx.t ?? ''), tx.plain, tx.st || 0); this.content = false; }
    return this.items;
  }
  /** the font has every character the text shows */
  covers() { const g = this.f.glyphs; for (const it of this.parsed()) if (isVisible(it.c) && !g.has(it.c)) return false; return true; }
  /** the preferred size of a text whose size a layout group controls (canvas units, margins included) */
  pref() { return preferred(this.f, this.parsed(), this.node.txt); }
  /**
   * draw at Kx, Ky device px per local unit; r: the text area's screen rect (null when the text is turned); ch: the
   * elements that scale the text (see snapAxis), with their screen rects
   */
  draw(Kx, Ky, k, r, dpr, ch) {
    this.dirty = false; this.K = [Kx, Ky];
    const n = this.node, tx = n.txt, f = this.f, el = n.t;
    // the text area in local units, and where it is on the screen in device px, so that the copy lands on
    // whole pixels (exact where nothing turns the text: then the browser resamples it)
    let W = el.offsetWidth, H = el.offsetHeight, ox = 0, oy = 0;
    if (r) { this.rx = r.left; this.ry = r.top; if (r.width > 0 || r.height > 0) { W = r.width / k[0]; H = r.height / k[1]; ox = r.left * dpr; oy = r.top * dpr; } }
    const items = this.parsed(), o = textOpts(tx);
    const ts = tx.auto ? autoSize(f, items, W, H, o, tx.auto, tx.sz) : typeset(f, items, tx.sz, W, H, o, false);
    // vertex colours: the gradient's corners (TL, TR, BL, BR) times the font colour, or a <color> tag's colour with the
    // lower of its and the font colour's alpha; made linear like the game does
    const c = tx.c || [1, 1, 1, 1], g = tx.g || [[1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1], [1, 1, 1, 1]];
    const tagCols = new Map();
    const cols = {
      g: g.map((x) => linC([x[0] * c[0], x[1] * c[1], x[2] * c[2], x[3] * c[3]])),
      tag: (t) => { let v = tagCols.get(t); if (!v) { const l = linC([t[0], t[1], t[2], Math.min(t[3], c[3])]); v = [l, l, l, l]; tagCols.set(t, v); } return v; },
    };
    const qs = quads(f, ts, W, H, tx.ha ?? 2, tx.va ?? 512, o, cols);
    if (!qs.length) { this.cv.style.display = 'none'; return; }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of qs) { x0 = Math.min(x0, q.x0 + Math.min(q.st, q.sb)); y0 = Math.min(y0, q.y0); x1 = Math.max(x1, q.x1 + Math.max(q.st, q.sb)); y1 = Math.max(y1, q.y1); }
    // device px, capped at 4096 a side
    const cap = Math.min(1, 4096 / Math.max(1, (x1 - x0) * Kx), 4096 / Math.max(1, (y1 - y0) * Ky)); Kx *= cap; Ky *= cap;
    const X0 = Math.floor(ox + x0 * Kx) - 1, Y0 = Math.floor(oy + y0 * Ky) - 1, X1 = Math.ceil(ox + x1 * Kx) + 1, Y1 = Math.ceil(oy + y1 * Ky) + 1;
    const DW = X1 - X0, DH = Y1 - Y0, dx = (X0 - ox) / Kx, dy = (Y0 - oy) / Ky;
    for (const q of qs) { q.x0 -= dx; q.x1 -= dx; q.y0 -= dy; q.y1 -= dy; }
    if (this.cv.width !== DW || this.cv.height !== DH) { this.cv.width = DW; this.cv.height = DH; }
    const cs = this.cv.style;
    cs.display = '';
    const sx = r && ch && ch.length && cap === 1 ? snapAxis(ch, 0, dpr, X0, r) : null, sy = sx && snapAxis(ch, 1, dpr, Y0, r);
    if (sy) {
      // under scaled elements: counter-scaled to the screen's pixels, placed by the translate (see snapAxis)
      const ux = sx.S / Kx, uy = sy.S / Ky;   // CSS px per layout px of the innermost scaled element
      cs.left = sx.off * ux + 'px'; cs.top = sy.off * uy + 'px'; cs.width = DW * ux + 'px'; cs.height = DH * uy + 'px';
      cs.transform = `translate(${sx.tr * ux}px,${sy.tr * uy}px) scale(${1 / sx.S},${1 / sy.S})`;
    } else {
      cs.left = dx + 'px'; cs.top = dy + 'px'; cs.width = DW / Kx + 'px'; cs.height = DH / Ky + 'px'; cs.transform = '';
    }
    // the shader's scale: sqrt(2) * _GradientScale * (_Sharpness + 1) * screen px per font unit (TMP takes the text's
    // lossy y scale); its weight: the face dilation
    const m = f.d.mat.f, ppf = (ts.sz / f.d.face.pt) * f.d.face.scale * Ky;
    const scale = Math.SQRT2 * (m._GradientScale || 5) * ((m._Sharpness || 0) + 1) * ppf;
    const weight = ((o.bold ? m._WeightBold ?? 0.75 : m._WeightNormal || 0) / 4 + (m._FaceDilate || 0)) * (m._ScaleRatioA ?? 1) * 0.5;
    this.last = { sz: ts.sz, Kx, Ky, scale, weight, W, H, DW, DH, X0, Y0, n: qs.length, scaled: !!sy };
    try { render(f, qs, Kx, Ky, DW, DH, scale, weight, this.ctx); } catch (e) { console.warn(e); glFailed = true; gl = null; }
  }
}
/**
 * Every frame (after the game's own updates): redraws the SDF texts that changed, whose size on the screen did or
 * that moved (checked every 10 frames). The texts' layout is read for all of them first, then they are drawn, so
 * that the page lays out once.
 */
export function updateSdfTexts() {
  if (!LIVE.size || lost || !initGL()) return;
  const dpr = window.devicePixelRatio || 1, todo = [];
  for (const t of LIVE) {
    const n = t.node;
    if (t.off || !n.shown() || n.t.style.display === 'none') { t.was = false; continue; }
    if (!t.was) { t.was = true; t.dirty = true; }
    const k = n.screenScale(); if (!(k[0] > 1e-3 && k[1] > 1e-3)) continue;
    const Kx = k[0] * dpr, Ky = k[1] * dpr;
    const moved = ++t.frames % 10 === t.phase;
    if (t.dirty || Math.abs(Kx / t.K[0] - 1) > 1e-4 || Math.abs(Ky / t.K[1] - 1) > 1e-4) todo.push([t, Kx, Ky, k, true]);
    else if (moved && !n.turned()) todo.push([t, Kx, Ky, k, false]);
  }
  if (!todo.length) return;
  // reads
  for (const e of todo) {
    const t = e[0], el = t.node.t;
    if (!el.getClientRects().length) { e[0] = null; continue; }                 // not rendered (a hidden parent)
    const turned = t.node.turned();
    e.push(turned ? null : el.getBoundingClientRect());
    if (!e[4]) { const r = e[5]; if (!r || (Math.abs(r.left - t.rx) <= 0.01 && Math.abs(r.top - t.ry) <= 0.01)) { e[0] = null; continue; } }
    const ch = turned ? null : t.node.scaleChain();
    if (ch) for (const c of ch) c.r = c.el.getBoundingClientRect();
    e.push(ch);
  }
  // draws
  for (const [t, Kx, Ky, k, , r, ch] of todo) if (t) t.draw(Kx, Ky, k, r, dpr, ch);
}
/** marks a canvas's SDF texts for redrawing (its layout changed) */
export function invalidateSdf(cv) { for (const t of LIVE) if (!cv || t.node.cv === cv) t.dirty = true; }
export function disposeSdf(cv) { for (const t of [...LIVE]) if (t.node.cv === cv) t.dispose(); }
