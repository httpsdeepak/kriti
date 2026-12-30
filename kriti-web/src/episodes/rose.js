/**
 * FORM//FLUX 01: a rose, typed petal by petal.
 * Direct port of episodes/rose.py.
 */
import { Part, SheetStack, lerp, linspace, smooth, tube, unit3 } from "../engine/geometry.js";
import { Lights } from "../engine/lighting.js";
import { Cue } from "../engine/timeline.js";
import { SOURCE_FILES, SOURCE_SPANS } from "../sources/rose.js";

const PETALS = 42;
const S_COUNT = 44;
const V_COUNT = 36;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

const STEM_U = 90;
const STEM_SIDES = 18;

const LEAF_BLADES = [
  [-0.78, 1.30, 0.80, 0.50],
  [-1.10, -1.25, 0.88, 0.46],
  [-1.45, 0.70, 0.62, 0.62],
];
const LEAF_U = 70;
const LEAF_S = 25;

const SEPAL_COUNT = 5;
const SEPAL_U = 30;
const SEPAL_S = 11;

// Precomputed parameter grids
const K_GRID = linspace(0, 1, PETALS);
const S_GRID = linspace(-1, 1, S_COUNT);
const V_GRID = linspace(0, 1, V_COUNT);
const Y_STEM = linspace(-1.95, 0.03, STEM_U);
const U_LEAF = linspace(0, 1, LEAF_U);
const S_LEAF = linspace(-1, 1, LEAF_S);
const U_SEPAL = linspace(0, 1, SEPAL_U);
const S_SEPAL = linspace(-1, 1, SEPAL_S);

function growPetals(bloom, t, outBuf) {
  const data = outBuf ?? new Float32Array(PETALS * S_COUNT * V_COUNT * 3);
  const sStride = V_COUNT * 3;
  const kStride = S_COUNT * sStride;

  for (let pi = 0; pi < PETALS; pi++) {
    const k = K_GRID[pi];
    const opening = smooth(0.0, 0.55, bloom - 0.45 * (1 - k));
    const lean = lerp(0.02, 0.98, Math.pow(k, 1.5)) * lerp(0.20, 1.0, opening);
    const cupRate = lerp(15.0, 4.6, Math.pow(k, 0.8));
    const lipMul = lerp(0.10, 1.75, k) * opening;
    const shutMul = 0.62 * Math.pow(k, 0.5) * (1 - opening);
    const spread = lerp(1.75, 0.80, Math.pow(k, 0.7));
    const turn = pi * GOLDEN;
    const kBase = pi * kStride;
    const baseLen = lerp(0.98, 1.06, k);
    const oneMinusLean = 1 - lean / 1.6;
    const openInv = 1 - opening;

    for (let si = 0; si < S_COUNT; si++) {
      const s = S_GRID[si];
      const absS = Math.abs(s);
      const s2 = s * s;
      const length = baseLen * (1 - 0.34 * Math.pow(absS, 2.8));
      const step = length / V_COUNT;
      const azimuth = turn + s * spread;
      const sinAz = Math.sin(azimuth);
      const cosAz = Math.cos(azimuth);
      const lipS = 0.55 + 0.75 * s2;
      const rScale = 1 + 0.07 * s;
      const ruffPhase = 5 * s + 9 * k + 0.9 * t;
      const sBase = kBase + si * sStride;

      let cumR = 0;
      let cumH = 0;
      for (let vi = 0; vi < V_COUNT; vi++) {
        const v = V_GRID[vi];
        const cup = 1.45 * Math.exp(-v * cupRate);
        const lip = smooth(0.55, 1.0, v) * lipMul * lipS;
        const shut = shutMul * smooth(0.25, 1.0, v);
        const angle = lean + oneMinusLean * cup + lip - shut;
        cumR += Math.sin(angle) * step;
        cumH += Math.cos(angle) * step;

        const v3 = v * v * v;
        const ruffle = Math.sin(ruffPhase) * v3 * k;
        const radius =
          cumR * rScale +
          0.022 * ruffle +
          0.20 * k * smooth(0, 0.3, v) * openInv;
        const height = cumH + 0.030 * ruffle - 0.10 * k;

        const idx = sBase + vi * 3;
        data[idx] = radius * sinAz;
        data[idx + 1] = height;
        data[idx + 2] = radius * cosAz;
      }
    }
  }
  return new SheetStack(PETALS, S_COUNT, V_COUNT, data);
}

function growStem(t) {
  const path = new Float32Array(STEM_U * 3);
  const radii = new Float64Array(STEM_U);
  for (let i = 0; i < STEM_U; i++) {
    const y = Y_STEM[i];
    path[i * 3] = 0.16 * Math.sin(1.1 * y) + 0.012 * Math.sin(0.8 * t) * y;
    path[i * 3 + 1] = y;
    path[i * 3 + 2] = 0.05 * Math.cos(1.4 * y) - 0.05;
    radii[i] = 0.040 + 0.055 * smooth(-0.22, 0.03, y);
  }
  return tube(path, radii, STEM_SIDES);
}

function growLeaves(t, outBuf) {
  const data = outBuf ?? new Float32Array(LEAF_BLADES.length * LEAF_U * LEAF_S * 3);
  const uStride = LEAF_S * 3;
  const bStride = LEAF_U * uStride;

  for (let bi = 0; bi < LEAF_BLADES.length; bi++) {
    const [y0, heading, size, lift] = LEAF_BLADES[bi];
    const sinH = Math.sin(heading);
    const cosH = Math.cos(heading);
    const xOff = 0.16 * Math.sin(1.1 * y0);
    const bBase = bi * bStride;

    for (let ui = 0; ui < LEAF_U; ui++) {
      const u = U_LEAF[ui];
      let width = 0.27 * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.75)), 0.85);
      width *= 1 + 0.10 * Math.abs(((u * 11) % 1) - 0.5);
      const upBase = lift * Math.sin(1.9 * u) - 0.62 * Math.pow(u, 2.6) + 0.02 * Math.sin(1.3 * t + 4 * u);
      const uBase = bBase + ui * uStride;

      for (let si = 0; si < LEAF_S; si++) {
        const s = S_LEAF[si];
        const absS = Math.abs(s);
        const out = u + 0.05 * absS * (1 - u);
        const up = upBase + 0.30 * width * absS;
        const side = s * width;
        const x = size * (out * sinH + side * cosH) + xOff;
        const z = size * (out * cosH - side * sinH);
        const idx = uBase + si * 3;
        data[idx] = x;
        data[idx + 1] = y0 + size * up;
        data[idx + 2] = z;
      }
    }
  }
  return new SheetStack(LEAF_BLADES.length, LEAF_U, LEAF_S, data);
}

function growSepals(bloom, outBuf) {
  const data = outBuf ?? new Float32Array(SEPAL_COUNT * SEPAL_U * SEPAL_S * 3);
  const uStride = SEPAL_S * 3;
  const aStride = SEPAL_U * uStride;

  for (let ai = 0; ai < SEPAL_COUNT; ai++) {
    const a = (ai * 2 * Math.PI) / 5 + 0.3;
    const sinA = Math.sin(a);
    const cosA = Math.cos(a);
    const aBase = ai * aStride;

    for (let ui = 0; ui < SEPAL_U; ui++) {
      const u = U_SEPAL[ui];
      const width = 0.15 * Math.pow(Math.sin(Math.PI * (0.16 + 0.84 * u)), 0.9);
      const r = 0.06 + 0.50 * u * lerp(0.75, 1.0, bloom);
      const y = -0.08 - 0.10 * Math.sin(Math.PI * u) - 0.22 * u * u * bloom;
      const uBase = aBase + ui * uStride;

      for (let si = 0; si < SEPAL_S; si++) {
        const s = S_SEPAL[si];
        const idx = uBase + si * 3;
        data[idx] = r * sinA + s * width * cosA;
        data[idx + 1] = y;
        data[idx + 2] = r * cosA - s * width * sinA;
      }
    }
  }
  return new SheetStack(SEPAL_COUNT, SEPAL_U, SEPAL_S, data);
}

export class Rose {
  constructor() {
    this.title = "rose";
    this.duration = 15.0;
    this.fov = 26.0;
    this.restTime = 11.0;
    this.fill = 0.20;
    this.glow = 0.20;
    this.halo = 0.95;
    this.formed = false;
    this.settle = [0.45, 0.80];
    this.swap = [2.0, -1.0]; // keep "i love you kriti" readable on highlights
    this.sparkle = 1.0;
    this.hollow = 1.0;
    this.driftFrom = 8.0;
    this.driftUntil = 14.0;
    this.driftShare = 0.035;
    this.lightTarget = [0.0, -0.3, 0.0];

    const text = "i love you kriti ";
    this.parts = [
      new Part("petals", "petal", { glyph: 0.031, chars: text }),
      new Part("stem", "leaf", { glyph: 0.030, lift: 1.5, chars: text }),
      new Part("leaves", "leaf", { glyph: 0.031, chars: text }),
      new Part("sepals", "leaf", { glyph: 0.027, chars: text }),
    ];

    this.palette = {
      petal: [
        [0.30, 0.00, 0.09],
        [1.00, 0.02, 0.33],
        [1.00, 0.47, 0.75],
      ],
      leaf: [
        [0.00, 0.10, 0.07],
        [0.02, 0.30, 0.17],
        [0.16, 0.56, 0.36],
      ],
    };

    this.lights = new Lights({ key: [-0.50, 0.95, 0.70], ambient: 0.42 });
    this.sourceFiles = SOURCE_FILES;
    this.sourceSpans = SOURCE_SPANS;

    // Reusable typed buffers so live animation does near-zero GC
    this._petalsBuf = new Float32Array(PETALS * S_COUNT * V_COUNT * 3);
    this._leavesBuf = new Float32Array(LEAF_BLADES.length * LEAF_U * LEAF_S * 3);
    this._sepalsBuf = new Float32Array(SEPAL_COUNT * SEPAL_U * SEPAL_S * 3);
  }

  cues() {
    return [
      new Cue(0.0, "grow_stem", "growing stem"),
      new Cue(1.3, "grow_leaves", "growing leaves"),
      new Cue(2.8, "grow_petals", "forming petals"),
      new Cue(6.0, "lay_text", "typesetting surface"),
      new Cue(8.0, "pose", "blooming"),
      new Cue(10.0, "drift", "releasing glyphs"),
      new Cue(12.2, "render_frame", "rendering"),
    ];
  }

  pose(t) {
    const bloom = 0.16 + 0.84 * smooth(5.6, 11.4, t);
    const breath = 0.012 * Math.sin(1.6 * t);
    const sway = 0.030 * Math.sin(0.9 * t);
    const parts = {
      petals: growPetals(bloom + breath, t, this._petalsBuf),
      stem: growStem(t),
      leaves: growLeaves(t, this._leavesBuf),
      sepals: growSepals(bloom, this._sepalsBuf),
    };
    for (const key of Object.keys(parts)) {
      const data = parts[key].data;
      for (let i = 0; i < data.length; i += 3) {
        data[i] += sway * smooth(-2.4, 0.6, data[i + 1]);
      }
    }
    return parts;
  }

  births() {
    const petals = new Float32Array(PETALS * S_COUNT * V_COUNT);
    for (let pi = 0; pi < PETALS; pi++) {
      const k = K_GRID[pi];
      const base = 1.9 + 3.3 * Math.pow(k, 0.9);
      for (let si = 0; si < S_COUNT; si++) {
        const sAbs = 0.15 * Math.abs(S_GRID[si]);
        const row = (pi * S_COUNT + si) * V_COUNT;
        for (let vi = 0; vi < V_COUNT; vi++) {
          petals[row + vi] = base + 0.9 * V_GRID[vi] + sAbs;
        }
      }
    }

    const stem = new Float32Array(STEM_U * STEM_SIDES);
    for (let ui = 0; ui < STEM_U; ui++) {
      const u = ui / (STEM_U - 1);
      stem.fill(-1.1 + 1.7 * u, ui * STEM_SIDES, (ui + 1) * STEM_SIDES);
    }

    const leafOffsets = [1.2, 0.9, 0.6];
    const leaves = new Float32Array(LEAF_BLADES.length * LEAF_U * LEAF_S);
    for (let bi = 0; bi < LEAF_BLADES.length; bi++) {
      for (let ui = 0; ui < LEAF_U; ui++) {
        const w = ui / (LEAF_U - 1);
        const start = (bi * LEAF_U + ui) * LEAF_S;
        leaves.fill(leafOffsets[bi] + 1.2 * w, start, start + LEAF_S);
      }
    }

    const sepals = new Float32Array(SEPAL_COUNT * SEPAL_U * SEPAL_S);
    for (let ai = 0; ai < SEPAL_COUNT; ai++) {
      for (let ui = 0; ui < SEPAL_U; ui++) {
        const q = ui / (SEPAL_U - 1);
        const start = (ai * SEPAL_U + ui) * SEPAL_S;
        sepals.fill(1.7 + 0.8 * q, start, start + SEPAL_S);
      }
    }
    return { petals, stem, leaves, sepals };
  }

  tones() {
    const petals = new Float32Array(PETALS * S_COUNT * V_COUNT);
    for (let pi = 0; pi < PETALS; pi++) {
      const k = K_GRID[pi];
      for (let si = 0; si < S_COUNT; si++) {
        const sAbs = Math.abs(S_GRID[si]);
        const sRim = 0.5 * smooth(0.75, 1.0, sAbs);
        const row = (pi * S_COUNT + si) * V_COUNT;
        for (let vi = 0; vi < V_COUNT; vi++) {
          const v = V_GRID[vi];
          const rim = smooth(0.80, 1.0, v) + sRim;
          const val = 0.06 + 0.62 * k * v + 0.55 * rim;
          petals[row + vi] = val < 0 ? 0 : val > 1 ? 1 : val;
        }
      }
    }

    const stem = new Float32Array(STEM_U * STEM_SIDES);
    stem.fill(0.25);

    const leaves = new Float32Array(LEAF_BLADES.length * LEAF_U * LEAF_S);
    for (let si = 0; si < LEAF_S; si++) {
      const edge = Math.abs(S_LEAF[si]);
      const vein = smooth(0.12, 0.0, edge) + 0.5 * smooth(0.8, 1.0, edge);
      const val = Math.min(Math.max(0.15 + vein, 0), 1);
      for (let bi = 0; bi < LEAF_BLADES.length; bi++) {
        for (let ui = 0; ui < LEAF_U; ui++) {
          leaves[(bi * LEAF_U + ui) * LEAF_S + si] = val;
        }
      }
    }

    const sepals = new Float32Array(SEPAL_COUNT * SEPAL_U * SEPAL_S);
    sepals.fill(0.35);

    return { petals, stem, leaves, sepals };
  }

  releases(text, rng) {
    const out = new Float32Array(text.count);
    for (let i = 0; i < text.count; i++) {
      const when = rng.uniform(this.driftFrom, this.driftUntil);
      out[i] = rng.random() < this.driftShare ? when : 1e6;
    }
    return out;
  }

  camera(t) {
    const turn = -0.55 + 1.05 * smooth(-3, 16, t) + 0.10 * Math.sin(0.4 * t);
    const rise = lerp(0.12, 0.50, smooth(3.0, 11.0, t));
    let dist = lerp(8.6, 9.4, smooth(0.5, 4.5, t));
    dist = lerp(dist, 9.5, smooth(6.0, 12.5, t));
    let aimY = lerp(-0.70, -0.22, smooth(0.6, 3.2, t));
    aimY = lerp(aimY, -0.36, smooth(6.0, 12.0, t));
    const aim = [0.0, aimY, 0.0];
    const [wx, wy, wz] = unit3(Math.sin(turn), Math.tan(rise), Math.cos(turn));
    return {
      eye: [aim[0] + wx * dist, aim[1] + wy * dist, aim[2] + wz * dist],
      target: aim,
      roll: 0.0,
    };
  }
}
