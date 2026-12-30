/**
 * Glyph rendering: font atlas baked into a WebGL2 TEXTURE_2D_ARRAY,
 * and GLSL ES 3.00 shaders with GPU-side assembly, curl wind, drift,
 * visibility, lighting, shadow, cavity AO, shimmer, and ramp selection.
 */
import { LIGHTING_GLSL } from "./lighting.js";

export const CELL = 1.3;            // atlas cell / font size
export const SOLID = 95;            // extra layer after printable ASCII
export const DENSE = "@#%&$8WM";    // strongest light
export const SYMBOLS = "@#$%&*+=<>[]{}"; // allowed besides letters and digits
export const SPARSE = "+=<>{}[]";   // deepest shade
export const RAMP = ".:=+*#%@";     // shade to light, for Part.ramp

export const QUAD = new Float32Array([-0.5, -0.5, 0.5, -0.5, -0.5, 0.5, 0.5, 0.5]);

/**
 * Atlas layer index for each character in a string.
 */
export function layer(chars) {
  const out = new Float32Array(chars.length);
  for (let i = 0; i < chars.length; i++) {
    const code = chars.charCodeAt(i);
    if (code === 0x2588 /* █ */) {
      out[i] = SOLID;
    } else {
      out[i] = Math.min(Math.max(code - 32, 0), 94);
    }
  }
  return out;
}

/**
 * Load DejaVuSansMono-Bold via FontFace and bake printable ASCII (32..126)
 * plus solid block (95) into a mip-mapped WebGL2 TEXTURE_2D_ARRAY.
 */
export async function createAtlas(gl, fontUrl, size = 72) {
  const font = new FontFace("KritiMono", `url(${fontUrl})`, { weight: "bold" });
  await font.load();
  document.fonts.add(font);

  const cell = Math.round((size * CELL) / 2) * 2;
  const canvas = document.createElement("canvas");
  canvas.width = cell;
  canvas.height = cell;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  const fontStr = `bold ${size}px "KritiMono", monospace`;
  ctx.font = fontStr;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";

  // Measure '0' advance & vertical metrics to match PIL getmetrics() centering
  const m = ctx.measureText("M");
  const ascent = m.fontBoundingBoxAscent ?? size * 0.78;
  const descent = m.fontBoundingBoxDescent ?? size * 0.22;
  const yCenter = cell / 2 + (ascent - descent) * 0.04;

  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(cell)) + 1, gl.R8, cell, cell, 96);

  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  const sliceData = new Uint8Array(cell * cell);
  for (let i = 0; i < 95; i++) {
    ctx.clearRect(0, 0, cell, cell);
    ctx.fillStyle = "#ffffff";
    ctx.font = fontStr;
    ctx.fillText(String.fromCharCode(32 + i), cell / 2, yCenter);
    const img = ctx.getImageData(0, 0, cell, cell).data;
    // Upload directly (no Y flip: v_uv.y goes 0 top to 1 bottom matching PIL)
    for (let p = 0; p < cell * cell; p++) {
      sliceData[p] = img[p * 4 + 3];
    }
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, cell, cell, 1, gl.RED, gl.UNSIGNED_BYTE, sliceData);
  }
  sliceData.fill(255);
  gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, SOLID, cell, cell, 1, gl.RED, gl.UNSIGNED_BYTE, sliceData);

  gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  const aniso =
    gl.getExtension("EXT_texture_filter_anisotropic") ||
    gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
  if (aniso) {
    const maxAniso = Math.min(8.0, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT));
    gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
  }

  return { texture: tex, cell };
}

/**
 * GLSL ES 3.00 sculpture vertex shader.
 * Moves per-character bilinear surface lookup, assemble(), curl(), drift(),
 * lighting, shadow, cavity AO, shimmer, and re-typing entirely to the GPU.
 */
export const SCULPTURE_VS = /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

${LIGHTING_GLSL}

const float FLIGHT = 0.95;

layout(location = 0) in vec2 corner;
// Per-glyph static attributes:
layout(location = 1) in vec4 i_grid;    // c00, nv, fu, fv
layout(location = 2) in vec4 i_a;       // scale, char, part, birth
layout(location = 3) in vec4 i_b;       // release, seed, tone, gain
layout(location = 4) in vec2 i_origin;  // screen x, y (in virtual 1080x1920 px)

uniform sampler2D u_pos_tex;
uniform int u_pos_tex_w;

uniform mat4 u_vp;
uniform vec3 u_eye, u_forward, u_right, u_up;
uniform float u_cam_dist, u_cam_focal, u_cam_cx, u_cam_cy;

uniform vec3 u_palette[48];
uniform float u_gloss[16];
uniform float u_time, u_cell, u_focal;
uniform float u_dense[8], u_sparse[8];
uniform vec2 u_swap;
uniform float u_ramp[8], u_ramped[16], u_life, u_hollow;
uniform float u_keep; // 0..1 adaptive glyph retention on slow devices

out vec2 v_uv;
flat out float v_layer;
flat out vec4 v_color;

float hash(float x) { return fract(sin(x * 91.345) * 47453.5453); }

vec3 curl(vec3 p, float t) {
    return vec3(
        sin(1.7 * p.y + t) + cos(2.3 * p.z - t),
        sin(1.9 * p.z + t) + cos(1.5 * p.x + t),
        sin(2.1 * p.x - t) + cos(1.8 * p.y + t)
    );
}

vec3 fetchPos(int idx) {
    return texelFetch(u_pos_tex, ivec2(idx % u_pos_tex_w, idx / u_pos_tex_w), 0).xyz;
}

void main() {
    float seed = i_b.y;
    // Uniform glyph thinning on low-tier/slow devices (independent of flight seed)
    if (u_keep < 0.999 && hash(seed * 37.13 + float(gl_InstanceID) * 0.017) > u_keep) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        v_uv = vec2(0.0);
        v_layer = 0.0;
        v_color = vec4(0.0);
        return;
    }

    float birth = i_a.w;
    float k = clamp((u_time - birth) / FLIGHT, 0.0, 1.0);
    if (k <= 0.0) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        v_uv = vec2(0.0);
        v_layer = 0.0;
        v_color = vec4(0.0);
        return;
    }

    // Bilinear surface point, tangent, normal from vertex position texture
    int c00 = int(i_grid.x + 0.5);
    int nv = int(i_grid.y + 0.5);
    float fu = i_grid.z;
    float fv = i_grid.w;
    vec3 p00 = fetchPos(c00);
    vec3 p01 = fetchPos(c00 + 1);
    vec3 p10 = fetchPos(c00 + nv);
    vec3 p11 = fetchPos(c00 + nv + 1);

    vec3 home = mix(mix(p00, p01, fv), mix(p10, p11, fv), fu);
    vec3 du = mix(p10 - p00, p11 - p01, fv);
    vec3 dv = mix(p01 - p00, p11 - p10, fu);
    vec3 T = normalize(du + vec3(1e-9, 0.0, 0.0));
    vec3 N = normalize(cross(du, dv) + vec3(0.0, 0.0, 1e-9));

    // assemble()
    float oneMinusK = 1.0 - k;
    float ease = 1.0 - oneMinusK * oneMinusK * oneMinusK;
    float arc = sin(3.14159265 * k) * (0.02 + 0.14 * seed);
    float ux = (i_origin.x - u_cam_cx) / u_cam_focal * u_cam_dist;
    float uy = (u_cam_cy - i_origin.y) / u_cam_focal * u_cam_dist;
    vec3 source = u_eye + ux * u_right + uy * u_up + u_cam_dist * u_forward;
    vec3 nearPos = home + 0.13 * curl(home * 1.3 + seed * 9.0, u_time);
    vec3 startPos = (seed < 0.2) ? source : nearPos;
    vec3 i_pos = startPos + (home - startPos) * ease;
    i_pos += arc * curl(home * 1.3 + seed * 2.0, u_time);
    float glowFly = (seed < 0.2) ? 0.40 : 0.03;
    float k7 = k * k * k; k7 = k7 * k7 * k;
    float alpha = smoothstep(0.0, 0.3, k) * mix(glowFly, 1.0, k7);

    // drift()
    float age = u_time - i_b.x;
    bool away = (age > 0.0 && age < 3.5);
    float aPos = max(age, 0.0);
    if (away) {
        vec3 push = N * (0.25 * aPos + 0.05 * aPos * aPos);
        vec3 rise = vec3(0.0, 0.16, 0.0) * (aPos > 0.0 ? pow(aPos, 1.5) : 0.0);
        vec3 wind = 0.10 * aPos * curl(i_pos * 1.6 + seed * 3.0, 0.6 * u_time);
        i_pos = i_pos + push + rise + wind;
    }
    // GLSL ES 3.00 forbids smoothstep(edge0, edge1, x) with edge0 >= edge1
    float fade = (age > 0.0) ? (1.0 - smoothstep(1.2, 3.4, age)) : 1.0;
    float back = smoothstep(3.6, 4.3, age);
    alpha *= (age > 3.5) ? back : fade;

    float landing = 1.0 - smoothstep(0.7, 1.0, k);
    float loose = away ? smoothstep(0.0, 0.5, age) : landing;

    if (alpha < 0.004) {
        gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        v_uv = vec2(0.0);
        v_layer = 0.0;
        v_color = vec4(0.0);
        return;
    }

    float tone = max(i_b.z, 0.0);
    float gain = i_b.w;
    int partIdx = int(i_a.z + 0.5);

    vec3 V = normalize(u_eye - i_pos);
    if (dot(N, V) < 0.0) { N = -N; T = -T; } // never mirrored
    float facing = dot(N, V);

    // lie on the surface, leaning slightly towards the reader
    vec3 N2 = normalize(mix(N, V, mix(0.38, 0.85, loose)));
    vec3 T2 = normalize(T - N2 * dot(T, N2));
    vec3 B2 = cross(N2, T2);

    vec4 clip = u_vp * vec4(i_pos, 1.0);
    vec2 uv = clip.xy / clip.w * 0.5 + 0.5;
    float z = dot(i_pos - u_eye, u_forward);

    // whole characters are hidden, never cut
    float seen = 0.0;
    float reach = i_a.x * u_focal / max(z, 0.1) * 0.32;
    for (int i = -1; i <= 1; i++) {
        for (int j = -1; j <= 1; j++) {
            float d = textureLod(u_depth, uv + vec2(float(i), float(j)) * reach * u_px, 0.0).r;
            seen += step(z - 0.009 - 0.016 * (1.0 - facing), d);
        }
    }
    seen = smoothstep(3.5, 7.0, seen);

    // one light sample per character
    vec3 L = normalize(u_key);
    float nl = dot(N, L);
    float sh = shadowSample(i_pos, N * (nl >= 0.0 ? 1.0 : -1.0));
    float ao = cavity(uv, z, 0.17 * u_hollow * u_focal / max(z, 0.1));
    float key = max(nl, 0.0) * sh + u_gain.w * max(-nl, 0.0) * (0.4 + 0.6 * sh);
    float rimBase = max(1.0 - facing, 0.0);
    float rim = (rimBase > 0.0 ? pow(rimBase, 2.5) : 0.0) * (0.35 + 0.65 * sh);
    float lit = (u_gain.y + u_gain.x * key + u_gain.z * rim) * mix(0.26, 1.0, ao * ao);

    // brushed metal: the text direction is the brushing direction
    float across = dot(T, normalize(L + V));
    float shineBase = max(1.0 - across * across, 0.0);
    float shine = shineBase > 0.0 ? pow(shineBase, 40.0) : 0.0;
    lit += u_gloss[partIdx] * shine * (0.25 + 0.75 * sh) * ao;
    lit = mix(lit, 0.70, loose);

    // shimmer and rare re-typed characters
    float beat = sin(u_time * (1.5 + 3.0 * seed) + seed * 80.0);
    float spark = (beat > 0.0 ? pow(beat, 24.0) : 0.0) * step(0.86, hash(seed * 7.0));
    float ch = i_a.y;
    int pick = int(clamp(hash(seed * 3.1) * 8.0, 0.0, 7.0));
    if (loose < 0.5) {
        if (lit > 1.02 && seed > u_swap.x) ch = u_dense[pick];
        if (lit < 0.20 && seed > u_swap.y) ch = u_sparse[pick];
    }
    if (u_ramped[partIdx] > 0.5) {
        float slope = u_gain.y + u_gain.x * max(nl, -0.35 * nl);
        float rStep = (slope * gain - 0.22) * 8.4 + (seed - 0.5) * 1.5;
        ch = u_ramp[int(clamp(rStep, 0.0, 7.0))];
    }
    float tick = floor(u_time * 9.0 + seed * 9.0);
    if (hash(tick * 0.17 + seed * 13.0) > 1.0 - 0.015 * u_life) {
        ch = 1.0 + floor(hash(tick + seed) * 93.0);
    }

    int m = partIdx * 3;
    vec3 body = mix(u_palette[m + 1], u_palette[m + 2], tone);
    vec3 color = mix(u_palette[m], body, smoothstep(0.05, 0.75, lit));
    color *= (0.30 + 1.05 * lit) * (1.0 + min(i_b.z, 0.0));
    color = mix(color, vec3(dot(color, vec3(0.33))) * 1.5, 0.22 * smoothstep(0.9, 1.5, lit));
    color *= mix(clamp(facing * 1.5, 0.30, 1.0), 1.0, loose);
    color *= gain * (1.0 + 1.6 * spark * u_life);

    float size = i_a.x * u_cell * mix(0.92, 1.10, smoothstep(0.2, 1.1, lit));
    vec3 world = i_pos + V * 0.012 + (T2 * corner.x + B2 * corner.y) * size;
    gl_Position = u_vp * vec4(world, 1.0);
    float finalAlpha = alpha * seen * smoothstep(0.02, 0.22, facing + loose);
    if (finalAlpha < 0.004) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    v_uv = vec2(corner.x + 0.5, 0.5 - corner.y);
    v_layer = ch;
    v_color = vec4(color, finalAlpha);
}
`;

export const SCULPTURE_FS = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2DArray;

uniform sampler2DArray u_atlas;
in vec2 v_uv;
flat in float v_layer;
flat in vec4 v_color;
out vec4 f_color;

void main() {
    float ink = texture(u_atlas, vec3(v_uv, floor(v_layer + 0.5)), -0.6).r;
    f_color = vec4(v_color.rgb * v_color.a * ink, 1.0);
}
`;
