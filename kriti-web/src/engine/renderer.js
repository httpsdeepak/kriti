/**
 * WebGL2 rendering pipeline shared by every episode.
 * Ported from engine/renderer.py (OpenGL 4.1 -> WebGL2 / GLSL ES 3.00).
 */
import { Camera, applyOrbit } from "./camera.js";
import { smooth, triangles } from "./geometry.js";
import {
  CELL,
  DENSE,
  QUAD,
  RAMP,
  SCULPTURE_FS,
  SCULPTURE_VS,
  SPARSE,
  SYMBOLS,
  createAtlas,
  layer,
} from "./glyphs.js";
import { Quotes } from "./quotes.js";
import { Typeset, createRng } from "./sampling.js";
import { Timeline } from "./timeline.js";

export const BASE_WIDTH = 1080;
export const BASE_HEIGHT = 1920;

const SHEET_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D u_pos_tex;
uniform int u_pos_tex_w;
uniform mat4 u_vp;
uniform vec3 u_eye, u_forward;

layout(location = 0) in float i_part;

out vec3 v_pos;
out float v_solid;
out float v_z;
flat out int v_part;

void main() {
    int idx = gl_VertexID;
    vec4 data = texelFetch(u_pos_tex, ivec2(idx % u_pos_tex_w, idx / u_pos_tex_w), 0);
    vec3 p = data.xyz;
    gl_Position = u_vp * vec4(p, 1.0);
    v_pos = p;
    v_solid = data.w;
    v_part = int(i_part + 0.5);
    v_z = dot(p - u_eye, u_forward);
}
`;

const SHEET_FS = /* glsl */ `#version 300 es
precision highp float;

uniform vec3 u_palette[48];
uniform vec3 u_key;
uniform float u_fill;
uniform float u_relief[16];
uniform vec3 u_eye;

in vec3 v_pos;
in float v_solid;
in float v_z;
flat in int v_part;

layout(location = 0) out vec4 f_tint;
layout(location = 1) out vec4 f_depth;

void main() {
    if (v_solid < 0.5) discard;
    vec3 n = normalize(cross(dFdx(v_pos), dFdy(v_pos)) + vec3(0.0, 0.0, 1e-9));
    vec3 L = normalize(u_key);
    float l = 0.25 + 0.75 * abs(dot(n, L));
    int m = v_part * 3;
    vec3 tint = u_palette[m] * u_fill * l;
    vec3 V = normalize(u_eye - v_pos);
    if (dot(n, V) < 0.0) n = -n;
    float lit = max(dot(n, L), 0.0);
    float edge = 1.0 - max(dot(n, V), 0.0);
    vec3 cloth = mix(u_palette[m], u_palette[m + 1], lit);
    tint += cloth * u_relief[v_part] * (0.10 + lit + 0.5 * edge * edge * edge);
    f_tint = vec4(tint, 1.0);
    f_depth = vec4(v_z, 0.0, 0.0, 1.0);
}
`;

const SHADOW_FS = /* glsl */ `#version 300 es
precision highp float;
in float v_solid;
out vec4 f_dummy;
void main() {
    if (v_solid < 0.5) discard;
    f_dummy = vec4(0.0);
}
`;

const SCREEN_VS = /* glsl */ `#version 300 es
precision highp float;
layout(location = 0) in vec2 corner;
out vec2 uv;
void main() {
    uv = corner + 0.5;
    gl_Position = vec4(corner * 2.0, 0.0, 1.0);
}
`;

const DOWN_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_px;
uniform float u_knee;
in vec2 uv;
out vec4 f;
void main() {
    vec3 c = texture(u_src, uv).rgb * 0.2;
    for (int i = 0; i < 4; i++) {
        vec2 s = vec2(float((i % 2) * 2 - 1), float((i / 2) * 2 - 1));
        c += texture(u_src, uv + s * u_px * 1.0).rgb * 0.125;
        c += texture(u_src, uv + s * u_px * vec2(2.0, 0.6)).rgb * 0.075;
    }
    float m = max(c.r, max(c.g, c.b));
    f = vec4(c * smoothstep(0.0, u_knee, m), 1.0);
}
`;

const UP_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_px;
uniform float u_mix;
in vec2 uv;
out vec4 f;
void main() {
    vec3 c = vec3(0.0);
    for (int i = -1; i <= 1; i++) {
        for (int j = -1; j <= 1; j++) {
            float w = float((2 - abs(i)) * (2 - abs(j))) / 16.0;
            c += texture(u_src, uv + vec2(float(i), float(j)) * u_px).rgb * w;
        }
    }
    f = vec4(c * u_mix, 1.0);
}
`;

const FINAL_FS = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D u_scene;
uniform sampler2D u_bloom;
uniform float u_glow;
uniform float u_time;
uniform float u_ss;
in vec2 uv;
out vec4 f;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
    vec2 q = uv; // WebGL2 canvas bottom-row first: no Y flip
    vec3 c = vec3(0.0);
    if (u_ss >= 1.99) {
        ivec2 sz = textureSize(u_scene, 0);
        ivec2 a = ivec2(q * vec2(sz) - 0.5);
        for (int i = 0; i < 4; i++) {
            ivec2 o = clamp(a + ivec2(i % 2, i / 2), ivec2(0), sz - 1);
            c += texelFetch(u_scene, o, 0).rgb * 0.25;
        }
    } else {
        c = texture(u_scene, q).rgb;
    }
    c += texture(u_bloom, q).rgb * u_glow;
    float m = max(c.r, max(c.g, c.b));
    c *= (m < 0.7 ? 1.0 : (0.7 + 0.3 * (1.0 - exp(-(m - 0.7) / 0.3))) / m);
    float n = hash(gl_FragCoord.xy + u_time) + hash(gl_FragCoord.yx - u_time) - 1.0;
    f = vec4(c + n / 255.0 * smoothstep(0.0, 0.01, m), 1.0);
}
`;

function compileShader(gl, type, src, label) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`Shader compile error (${label}):\n${info}`);
  }
  return s;
}

function createProgram(gl, vsSrc, fsSrc, label) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc, `${label} VS`);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc, `${label} FS`);
  const p = gl.createProgram();
  gl.attachShader(p, vs);
  gl.attachShader(p, fs);
  gl.linkProgram(p);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(p);
    gl.deleteProgram(p);
    throw new Error(`Program link error (${label}):\n${info}`);
  }
  const uniforms = {};
  const count = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < count; i++) {
    const u = gl.getActiveUniform(p, i);
    const name = u.name.replace(/\[0\]$/, "");
    uniforms[name] = gl.getUniformLocation(p, name);
  }
  return { program: p, uniforms };
}

export function detectWebGL2(canvas) {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
    powerPreference: "high-performance",
  });
  if (!gl) {
    return {
      ok: false,
      error: "WebGL2 is not available in this browser or device. Please use a modern browser (Chrome, Edge, Firefox, or Safari 15+) with hardware acceleration enabled.",
    };
  }
  const extFloat = gl.getExtension("EXT_color_buffer_float");
  const extHalfFloat = gl.getExtension("EXT_color_buffer_half_float");
  if (!extFloat && !extHalfFloat) {
    return {
      ok: false,
      error: "Required WebGL2 extension missing: neither EXT_color_buffer_float nor EXT_color_buffer_half_float is supported by your GPU/browser. HDR bloom and depth occlusion require float framebuffer rendering.",
    };
  }
  return {
    ok: true,
    gl,
    hasColorFloat: Boolean(extFloat),
    hasColorHalfFloat: Boolean(extHalfFloat),
    depthFormat: extFloat ? gl.R32F : gl.R16F,
    depthType: extFloat ? gl.FLOAT : gl.HALF_FLOAT,
  };
}

export class Studio {
  constructor(gl, caps, episode, opts = {}) {
    this.gl = gl;
    this.caps = caps;
    this.episode = episode;
    this.fps = opts.fps ?? 30;
    this.ss = opts.oversample ?? 2;
    this.shadowSize = opts.shadowSize ?? 2048;
    this.glyphKeep = opts.glyphKeep ?? 1.0;
    this.width = opts.width ?? BASE_WIDTH;
    this.height = opts.height ?? BASE_HEIGHT;

    this.timeline = new Timeline(episode.cues(), episode.duration, this.fps);
    this.quotes = new Quotes(this.timeline, BASE_HEIGHT + 40, episode.sourceFiles, episode.sourceSpans);
    this.camera = new Camera(this.width, this.height, this.height / 2, episode.fov);
    this.virtualCamera = new Camera(BASE_WIDTH, BASE_HEIGHT, BASE_HEIGHT / 2, episode.fov);

    this.orbit = { yaw: 0, pitch: 0, zoom: 1.0 };

    this.typeset();
    this.initPrograms();
    this.initGeometry();
    this.allocateRenderTargets(this.width, this.height, this.ss, this.shadowSize);

    this.rampLayers = layer(RAMP);
    this.denseLayers = layer(DENSE);
    this.sparseLayers = layer(SPARSE);
  }

  async loadAtlas(fontUrl) {
    this.atlas = await createAtlas(this.gl, fontUrl, 72);
    const err = this.gl.getError();
    if (err !== this.gl.NO_ERROR) {
      console.warn(`WebGL error after atlas upload: 0x${err.toString(16)}`);
    }
  }

  typeset() {
    const ep = this.episode;
    const rest = ep.pose(ep.restTime);
    const births = ep.births();
    const text = (this.text = new Typeset(ep.parts, rest, births));
    const rng = createRng(7);

    this.seed = new Float32Array(text.count);
    for (let i = 0; i < text.count; i++) {
      this.seed[i] = rng.random();
      text.birth[i] += 0.22 * this.seed[i];
    }

    // Flatten tones
    const epTones = ep.tones();
    const flatTones = new Float32Array(text.totalVertices);
    for (let i = 0; i < ep.parts.length; i++) {
      const p = ep.parts[i];
      flatTones.set(epTones[p.name], text.partOffsets[i]);
    }
    this.tone = text.gatherScalar(flatTones);

    this.gain = new Float32Array(text.count);
    for (let i = 0; i < text.count; i++) {
      this.gain[i] = ep.parts[text.part[i]].lift;
    }

    this.release = ep.releases(text, rng);

    // Each row quotes the real Python line of code active when it is typed
    this.chars = new Float32Array(text.count);
    this.origin = new Float32Array(text.count * 2);
    const rowStarts = text.rowStart;
    for (let r = 0; r < rowStarts.length; r++) {
      const a = rowStarts[r];
      const b = r + 1 < rowStarts.length ? rowStarts[r + 1] : text.count;
      const rowBirths = Array.from(text.birth.subarray(a, b)).sort((x, y) => x - y);
      let moment = rowBirths[Math.floor(rowBirths.length / 2)];
      if (ep.formed) {
        moment = rng.uniform(0, ep.duration);
      }
      let q = this.quotes.typedLine(Math.max(moment, 0));
      let str = q.text;
      let xs = q.x;
      if (ep.formed) {
        const keepChars = [];
        const keepX = [];
        for (let i = 0; i < str.length; i++) {
          const ch = str[i];
          if (/[a-zA-Z0-9]/.test(ch) || (ep.symbols ?? SYMBOLS).includes(ch)) {
            keepChars.push(ch);
            keepX.push(xs[i]);
          }
        }
        str = keepChars.length ? keepChars.join("") : "#";
        xs = keepX.length ? keepX : [xs[0] ?? 112];
      }
      const partChars = ep.parts[text.part[a]].chars;
      if (partChars) str = partChars;
      const chLayers = layer(str);
      for (let i = a; i < b; i++) {
        const pick = text.column[i] % str.length;
        this.chars[i] = chLayers[pick];
        this.origin[i * 2] = xs[pick % xs.length];
        this.origin[i * 2 + 1] = q.y;
      }
    }

    // Per-vertex part index for SHEET_VS
    this.vertexPart = new Float32Array(text.totalVertices);
    for (let i = 0; i < ep.parts.length; i++) {
      const p = ep.parts[i];
      const sh = text.shapes[p.name];
      this.vertexPart.fill(i, sh.offset, sh.offset + sh.count);
    }

    // Pre-allocate position texture buffer (RGBA32F: x, y, z, solid)
    const maxTex = this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE);
    this.posTexW = Math.min(1024, maxTex);
    this.posTexH = Math.ceil(text.totalVertices / this.posTexW);
    this.posData = new Float32Array(this.posTexW * this.posTexH * 4);
    this.vertexBirth = text.vertexBirth;

    // Palette & part uniform arrays
    this.paletteFlat = new Float32Array(48 * 3);
    for (let i = 0; i < ep.parts.length; i++) {
      const mat = ep.palette[ep.parts[i].material];
      for (let j = 0; j < 3; j++) {
        const dst = (i * 3 + j) * 3;
        this.paletteFlat[dst] = mat[j][0];
        this.paletteFlat[dst + 1] = mat[j][1];
        this.paletteFlat[dst + 2] = mat[j][2];
      }
    }
    this.glossArr = new Float32Array(16);
    this.reliefArr = new Float32Array(16);
    this.rampedArr = new Float32Array(16);
    for (let i = 0; i < ep.parts.length; i++) {
      this.glossArr[i] = ep.parts[i].gloss;
      this.reliefArr[i] = ep.parts[i].relief;
      this.rampedArr[i] = ep.parts[i].ramp;
    }
  }

  initPrograms() {
    const gl = this.gl;
    this.sheetProg = createProgram(gl, SHEET_VS, SHEET_FS, "sheet");
    this.shadowProg = createProgram(gl, SHEET_VS, SHADOW_FS, "shadow");
    this.glyphProg = createProgram(gl, SCULPTURE_VS, SCULPTURE_FS, "glyph");
    this.downProg = createProgram(gl, SCREEN_VS, DOWN_FS, "down");
    this.upProg = createProgram(gl, SCREEN_VS, UP_FS, "up");
    this.finalProg = createProgram(gl, SCREEN_VS, FINAL_FS, "final");
  }

  initGeometry() {
    const gl = this.gl;
    const text = this.text;

    // Position texture (RGBA32F, NEAREST — core WebGL2)
    this.posTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, this.posTexW, this.posTexH);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Sheet & shadow VAO (uses gl_VertexID to read u_pos_tex, only part index in VBO)
    const faceChunks = [];
    let totalIdx = 0;
    for (const part of this.episode.parts) {
      const sh = text.shapes[part.name];
      const idx = triangles(sh.n, sh.nu, sh.nv, sh.offset);
      faceChunks.push(idx);
      totalIdx += idx.length;
    }
    const allIdx = new Uint32Array(totalIdx);
    let writeAt = 0;
    for (const chunk of faceChunks) {
      allIdx.set(chunk, writeAt);
      writeAt += chunk.length;
    }
    this.indexCount = totalIdx;

    this.sheetVao = gl.createVertexArray();
    gl.bindVertexArray(this.sheetVao);
    this.partBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.partBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.vertexPart, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 1, gl.FLOAT, false, 0, 0);
    this.indexBuf = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.indexBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, allIdx, gl.STATIC_DRAW);

    // Screen quad VAO
    this.quadBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(gl.ARRAY_BUFFER, QUAD, gl.STATIC_DRAW);
    this.screenVao = gl.createVertexArray();
    gl.bindVertexArray(this.screenVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Instanced glyph VAO (all static! Zero per-glyph CPU upload per frame)
    const count = text.count;
    const iA = new Float32Array(count * 4);
    const iB = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      iA[i * 4] = text.scale[i];
      iA[i * 4 + 1] = this.chars[i];
      iA[i * 4 + 2] = text.part[i];
      iA[i * 4 + 3] = text.birth[i];

      iB[i * 4] = this.release[i];
      iB[i * 4 + 1] = this.seed[i];
      iB[i * 4 + 2] = this.tone[i];
      iB[i * 4 + 3] = this.gain[i];
    }

    this.glyphVao = gl.createVertexArray();
    gl.bindVertexArray(this.glyphVao);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.gridBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.gridBuf);
    gl.bufferData(gl.ARRAY_BUFFER, text.gridUV, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(1, 1);

    this.iABuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.iABuf);
    gl.bufferData(gl.ARRAY_BUFFER, iA, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(2, 1);

    this.iBBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.iBBuf);
    gl.bufferData(gl.ARRAY_BUFFER, iB, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(3, 1);

    this.originBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.originBuf);
    gl.bufferData(gl.ARRAY_BUFFER, this.origin, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 2, gl.FLOAT, false, 0, 0);
    gl.vertexAttribDivisor(4, 1);

    gl.bindVertexArray(null);
  }

  allocateRenderTargets(width, height, ss = this.ss, shadowSize = this.shadowSize) {
    const gl = this.gl;
    this.disposeRenderTargets();

    this.width = Math.max(2, Math.round(width));
    this.height = Math.max(2, Math.round(height));
    this.ss = ss;
    this.shadowSize = shadowSize;
    this.bigW = Math.max(2, Math.round(this.width * ss));
    this.bigH = Math.max(2, Math.round(this.height * ss));

    this.camera.resize(this.width, this.height, this.height / 2);

    // Scene color (RGBA16F)
    this.sceneTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, this.bigW, this.bigH);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Linear depth (R32F or R16F fallback)
    this.depthTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, this.caps.depthFormat, this.bigW, this.bigH);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    // Depth renderbuffer for sheet MRT pass
    this.sheetDepthRb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this.sheetDepthRb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, this.bigW, this.bigH);

    // Sheet MRT framebuffer
    this.sheetFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sheetFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, this.depthTex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.sheetDepthRb);
    gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
    this.checkFbo("sheetFbo");

    // Scene-only framebuffer (for additive glyph pass)
    this.sceneFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.sceneTex, 0);
    this.checkFbo("sceneFbo");

    // Shadow depth texture
    this.shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, shadowSize, shadowSize);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.NONE);

    this.shadowFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    gl.drawBuffers([gl.NONE]);
    gl.readBuffer(gl.NONE);
    this.checkFbo("shadowFbo");

    // 7-level bloom mip chain
    this.chain = [];
    let w = this.width;
    let h = this.height;
    for (let i = 0; i < 7; i++) {
      w = Math.max(Math.floor(w / 2), 2);
      h = Math.max(Math.floor(h / 2), 2);
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      this.checkFbo(`bloom[${i}]`);
      this.chain.push({ tex, fbo, w, h });
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  checkFbo(name) {
    const gl = this.gl;
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      throw new Error(`Framebuffer incomplete (${name}): 0x${status.toString(16)}`);
    }
  }

  disposeRenderTargets() {
    const gl = this.gl;
    if (this.sceneTex) gl.deleteTexture(this.sceneTex);
    if (this.depthTex) gl.deleteTexture(this.depthTex);
    if (this.shadowTex) gl.deleteTexture(this.shadowTex);
    if (this.sheetDepthRb) gl.deleteRenderbuffer(this.sheetDepthRb);
    if (this.sheetFbo) gl.deleteFramebuffer(this.sheetFbo);
    if (this.sceneFbo) gl.deleteFramebuffer(this.sceneFbo);
    if (this.shadowFbo) gl.deleteFramebuffer(this.shadowFbo);
    if (this.chain) {
      for (const lvl of this.chain) {
        gl.deleteTexture(lvl.tex);
        gl.deleteFramebuffer(lvl.fbo);
      }
    }
    this.chain = [];
  }

  uploadPose(pose, t) {
    const gl = this.gl;
    const ep = this.episode;
    const out = this.posData;
    const [s0, s1] = ep.settle;
    const birthArr = this.vertexBirth;

    for (let i = 0; i < ep.parts.length; i++) {
      const part = ep.parts[i];
      const stack = pose[part.name];
      const src = stack.data;
      const offset = this.text.partOffsets[i];
      const count = stack.count;
      for (let v = 0; v < count; v++) {
        const vi = offset + v;
        const s3 = v * 3;
        const d4 = vi * 4;
        out[d4] = src[s3];
        out[d4 + 1] = src[s3 + 1];
        out[d4 + 2] = src[s3 + 2];
        out[d4 + 3] = smooth(s0, s1, t - birthArr[vi]);
      }
    }

    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      this.posTexW,
      this.posTexH,
      gl.RGBA,
      gl.FLOAT,
      out
    );
  }

  renderTime(t) {
    const gl = this.gl;
    const ep = this.episode;
    const { eye, target, roll } = ep.camera(t);
    const orbitedEye = applyOrbit(eye, target, this.orbit.yaw, this.orbit.pitch, this.orbit.zoom);
    this.camera.look(orbitedEye, target, roll);
    this.virtualCamera.look(orbitedEye, target, roll);
    const vp = this.camera.viewProjection();
    const lightVp = ep.lights.matrix(ep.lightTarget);

    // 1. Evaluate pose & upload single RGBA32F vertex position texture
    const pose = ep.pose(t);
    this.uploadPose(pose, t);

    // Common state
    gl.disable(gl.CULL_FACE);

    // 2. Shadow pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFbo);
    gl.viewport(0, 0, this.shadowSize, this.shadowSize);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clearDepth(1.0);
    gl.clear(gl.DEPTH_BUFFER_BIT);

    gl.useProgram(this.shadowProg.program);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.uniform1i(this.shadowProg.uniforms.u_pos_tex, 0);
    gl.uniform1i(this.shadowProg.uniforms.u_pos_tex_w, this.posTexW);
    gl.uniformMatrix4fv(this.shadowProg.uniforms.u_vp, false, lightVp);
    gl.bindVertexArray(this.sheetVao);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);

    // 3. Sheet MRT pass (occluders + linear depth)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sheetFbo);
    gl.viewport(0, 0, this.bigW, this.bigH);
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.clearBufferfv(gl.COLOR, 0, [0.0, 0.0, 0.0, 1.0]);
    gl.clearBufferfv(gl.COLOR, 1, [99.0, 0.0, 0.0, 1.0]);
    gl.clearBufferfv(gl.DEPTH, 0, [1.0]);

    gl.useProgram(this.sheetProg.program);
    const su = this.sheetProg.uniforms;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.uniform1i(su.u_pos_tex, 0);
    gl.uniform1i(su.u_pos_tex_w, this.posTexW);
    gl.uniformMatrix4fv(su.u_vp, false, vp);
    gl.uniform3fv(su.u_eye, this.camera.eye);
    gl.uniform3fv(su.u_forward, this.camera.forward);
    gl.uniform3fv(su.u_key, ep.lights.key);
    gl.uniform3fv(su.u_palette, this.paletteFlat);
    gl.uniform1f(su.u_fill, ep.fill);
    gl.uniform1fv(su.u_relief, this.reliefArr);
    gl.bindVertexArray(this.sheetVao);
    gl.drawElements(gl.TRIANGLES, this.indexCount, gl.UNSIGNED_INT, 0);

    // 4. Instanced glyph pass (additive, GPU-animated)
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.sceneFbo);
    gl.viewport(0, 0, this.bigW, this.bigH);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    gl.useProgram(this.glyphProg.program);
    const gu = this.glyphProg.uniforms;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas.texture);
    gl.uniform1i(gu.u_atlas, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.depthTex);
    gl.uniform1i(gu.u_depth, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.uniform1i(gu.u_shadow, 2);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.posTex);
    gl.uniform1i(gu.u_pos_tex, 3);
    gl.uniform1i(gu.u_pos_tex_w, this.posTexW);

    gl.uniformMatrix4fv(gu.u_vp, false, vp);
    gl.uniform3fv(gu.u_eye, this.camera.eye);
    gl.uniform3fv(gu.u_forward, this.camera.forward);
    gl.uniform3fv(gu.u_right, this.camera.right);
    gl.uniform3fv(gu.u_up, this.camera.up);
    gl.uniform1f(gu.u_cam_dist, this.virtualCamera.distance);
    gl.uniform1f(gu.u_cam_focal, this.virtualCamera.focal);
    gl.uniform1f(gu.u_cam_cx, this.virtualCamera.centerX);
    gl.uniform1f(gu.u_cam_cy, this.virtualCamera.centerY);

    gl.uniformMatrix4fv(gu.u_light_vp, false, lightVp);
    gl.uniform3fv(gu.u_key, ep.lights.key);
    gl.uniform4f(gu.u_gain, ep.lights.keyGain, ep.lights.ambient, ep.lights.rim, ep.lights.through);
    gl.uniform2f(gu.u_px, 1.0 / this.bigW, 1.0 / this.bigH);
    gl.uniform1f(gu.u_focal, this.camera.focal * this.ss);
    gl.uniform1f(gu.u_time, t);
    gl.uniform1f(gu.u_cell, CELL);
    gl.uniform3fv(gu.u_palette, this.paletteFlat);
    gl.uniform1fv(gu.u_gloss, this.glossArr);
    gl.uniform2f(gu.u_swap, ep.swap[0], ep.swap[1]);
    gl.uniform1fv(gu.u_ramped, this.rampedArr);
    gl.uniform1f(gu.u_life, ep.sparkle);
    gl.uniform1f(gu.u_hollow, ep.hollow);
    gl.uniform1fv(gu.u_ramp, this.rampLayers);
    gl.uniform1fv(gu.u_dense, this.denseLayers);
    gl.uniform1fv(gu.u_sparse, this.sparseLayers);
    gl.uniform1f(gu.u_keep, this.glyphKeep);

    gl.bindVertexArray(this.glyphVao);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.text.count);

    // 5. Bloom downsample chain
    gl.disable(gl.BLEND);
    gl.bindVertexArray(this.screenVao);
    gl.useProgram(this.downProg.program);
    const du = this.downProg.uniforms;
    let srcTex = this.sceneTex;
    let srcW = this.bigW;
    let srcH = this.bigH;
    for (let i = 0; i < this.chain.length; i++) {
      const lvl = this.chain[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, lvl.fbo);
      gl.viewport(0, 0, lvl.w, lvl.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, srcTex);
      gl.uniform1i(du.u_src, 0);
      gl.uniform1f(du.u_knee, i === 0 ? 0.25 : 1e-5);
      gl.uniform2f(du.u_px, 1.0 / srcW, 1.0 / srcH);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      srcTex = lvl.tex;
      srcW = lvl.w;
      srcH = lvl.h;
    }

    // 6. Bloom upsample additive chain
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(this.upProg.program);
    const uu = this.upProg.uniforms;
    for (let i = this.chain.length - 1; i > 0; i--) {
      const small = this.chain[i];
      const targetLvl = this.chain[i - 1];
      gl.bindFramebuffer(gl.FRAMEBUFFER, targetLvl.fbo);
      gl.viewport(0, 0, targetLvl.w, targetLvl.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, small.tex);
      gl.uniform1i(uu.u_src, 0);
      gl.uniform1f(uu.u_mix, ep.halo);
      gl.uniform2f(uu.u_px, 1.0 / small.w, 1.0 / small.h);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    // 7. Final composite to canvas
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.gl.drawingBufferWidth, this.gl.drawingBufferHeight);
    gl.useProgram(this.finalProg.program);
    const fu = this.finalProg.uniforms;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.sceneTex);
    gl.uniform1i(fu.u_scene, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.chain[0].tex);
    gl.uniform1i(fu.u_bloom, 1);
    gl.uniform1f(fu.u_glow, ep.glow);
    gl.uniform1f(fu.u_time, t);
    gl.uniform1f(fu.u_ss, this.ss);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    gl.bindVertexArray(null);
  }
}
