/**
 * Lighting rig matching engine/lighting.py.
 * Light is evaluated once per character, on the GPU.
 */
import { unit3, cross3 } from "./geometry.js";

export class Lights {
  constructor(opts = {}) {
    this.key = opts.key ?? [-0.55, 0.85, 0.75];
    this.keyGain = opts.keyGain ?? 1.05;
    this.ambient = opts.ambient ?? 0.30;
    this.rim = opts.rim ?? 0.55;
    this.through = opts.through ?? 0.30;
    this.span = opts.span ?? 2.6;
  }

  /**
   * Orthographic view from the key light, column-major Float32Array(16).
   */
  matrix(target) {
    const [dx, dy, dz] = unit3(this.key[0], this.key[1], this.key[2]);
    const [rxRaw, ryRaw, rzRaw] = cross3(0, 1, 0, dx, dy, dz);
    const [rx, ry, rz] = unit3(rxRaw, ryRaw, rzRaw);
    const [ux, uy, uz] = cross3(dx, dy, dz, rx, ry, rz);
    const inv = 1.0 / this.span;
    const invZ = 0.5 / this.span;

    const m00 = rx * inv,  m01 = ry * inv,  m02 = rz * inv;
    const m10 = ux * inv,  m11 = uy * inv,  m12 = uz * inv;
    const m20 = -dx * invZ, m21 = -dy * invZ, m22 = -dz * invZ;

    const tx = -(m00 * target[0] + m01 * target[1] + m02 * target[2]);
    const ty = -(m10 * target[0] + m11 * target[1] + m12 * target[2]);
    const tz = -(m20 * target[0] + m21 * target[1] + m22 * target[2]);

    // column-major
    return new Float32Array([
      m00, m10, m20, 0,
      m01, m11, m21, 0,
      m02, m12, m22, 0,
      tx,  ty,  tz,  1,
    ]);
  }
}

export const LIGHTING_GLSL = /* glsl */ `
uniform sampler2D u_shadow;
uniform sampler2D u_depth;
uniform mat4 u_light_vp;
uniform vec3 u_key;
uniform vec4 u_gain;      // key, ambient, rim, through
uniform vec2 u_px;        // one render pixel in uv units

float shadowSample(vec3 p, vec3 n) {
    vec4 q = u_light_vp * vec4(p + n * 0.03, 1.0);
    vec3 s = q.xyz * 0.5 + 0.5;
    float sum = 0.0;
    for (int i = -1; i <= 1; i++) {
        for (int j = -1; j <= 1; j++) {
            float d = textureLod(u_shadow, s.xy + vec2(float(i), float(j)) * 0.004, 0.0).r;
            sum += step(s.z - 0.006, d);
        }
    }
    return sum / 9.0;
}

// screen-space occlusion around one character
float cavity(vec2 uv, float z, float radius) {
    float sum = 0.0;
    for (int i = 0; i < 16; i++) {
        float fi = float(i);
        float a = fi * 2.39996;
        float r = sqrt((fi + 0.5) / 16.0);
        vec2 o = vec2(cos(a), sin(a)) * r * radius;
        float d = textureLod(u_depth, uv + o * u_px, 0.0).r;
        float gap = z - d;
        sum += smoothstep(0.03, 0.18, gap) * (1.0 - smoothstep(0.5, 1.4, gap));
    }
    return 1.0 - sum / 16.0;
}
`;
