/**
 * Deterministic PRNG for repeatable typesetting, matching the role of
 * numpy.random.default_rng(7) (note: exact sequence differs from PCG64).
 */
export function createRng(seed = 7) {
  let state = seed >>> 0;
  return {
    random() {
      // Mulberry32
      state = (state + 0x6d2b79f5) >>> 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    },
    uniform(lo, hi) {
      return lo + (hi - lo) * this.random();
    },
  };
}

/**
 * ASCII sampling: lay lines of text over real 3D surfaces.
 * Matches engine/sampling.py.
 */
import { curvature, smooth } from "./geometry.js";

export const ADVANCE = 0.66; // character width / height
export const LEADING = 0.86; // row pitch / height

/**
 * Linear interpolation helper matching np.interp(x, xp, fp) for strictly
 * increasing xp.
 */
function interp1(x, xp, fp) {
  const n = xp.length;
  if (x <= xp[0]) return fp[0];
  if (x >= xp[n - 1]) return fp[n - 1];
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (xp[mid] <= x) lo = mid;
    else hi = mid;
  }
  const span = xp[hi] - xp[lo];
  const f = span > 0 ? (x - xp[lo]) / span : 0;
  return fp[lo] + (fp[hi] - fp[lo]) * f;
}

/**
 * Linear interpolation on index grid xp = [0, 1, ..., n-1]
 */
function interpIdx(x, arr) {
  const n = arr.length;
  if (x <= 0) return arr[0];
  if (x >= n - 1) return arr[n - 1];
  const i = Math.floor(x);
  const f = x - i;
  return arr[i] * (1 - f) + arr[i + 1] * f;
}

function layText(data, sheetBase, nu, nv, size, density, bendArr, bendBase, thin = false) {
  // Arc length along v: max step across all u for each v interval
  const step = new Float64Array(nu * (nv - 1));
  const rise = new Float64Array(nv);
  const fit = new Float64Array(nu * nv);

  for (let u = 0; u < nu; u++) {
    const uOff = sheetBase + u * nv * 3;
    const fOff = u * nv;
    let cum = 0;
    fit[fOff] = 0;
    for (let v = 0; v < nv - 1; v++) {
      const a = uOff + v * 3;
      const b = a + 3;
      const d = Math.hypot(data[b] - data[a], data[b + 1] - data[a + 1], data[b + 2] - data[a + 2]);
      step[u * (nv - 1) + v] = d;
      cum += d;
      fit[fOff + v + 1] = cum * density / (size * LEADING);
    }
  }

  let maxFit = 1e-6;
  for (let i = 0; i < fit.length; i++) if (fit[i] > maxFit) maxFit = fit[i];

  rise[0] = 0;
  for (let v = 0; v < nv - 1; v++) {
    let m = 0;
    for (let u = 0; u < nu; u++) {
      const d = step[u * (nv - 1) + v];
      if (d > m) m = d;
    }
    rise[v + 1] = rise[v] + m;
  }

  const totalRise = rise[nv - 1];
  const rows = Math.max(Math.floor(totalRise * density / (size * LEADING)), 2);

  if (thin) {
    const mul = Math.max(rows / maxFit, 1);
    for (let i = 0; i < fit.length; i++) fit[i] *= mul;
  }

  const vIdx = new Float64Array(nv);
  for (let v = 0; v < nv; v++) vIdx[v] = v;

  const below = new Float64Array(nu);
  const here = new Float64Array(nu);
  const line = new Float64Array(nu * 3);
  const pack = new Float64Array(nu);
  const walk = new Float64Array(nu);

  const outU = [];
  const outV = [];
  const outScale = [];
  const outRow = [];

  for (let row = 0; row < rows; row++) {
    const h = ((row + 0.5) / rows) * totalRise;
    const v = interp1(h, rise, vIdx);
    const j = Math.min(Math.floor(v), nv - 2);
    const f = v - j;
    const omf = 1 - f;

    for (let u = 0; u < nu; u++) {
      const p0 = sheetBase + (u * nv + j) * 3;
      const p1 = p0 + 3;
      line[u * 3] = data[p0] * omf + data[p1] * f;
      line[u * 3 + 1] = data[p0 + 1] * omf + data[p1 + 1] * f;
      line[u * 3 + 2] = data[p0 + 2] * omf + data[p1 + 2] * f;
      pack[u] = density * (1 + 0.35 * smooth(2, 14, bendArr[bendBase + u * nv + j]));
      here[u] = fit[u * nv + j] * omf + fit[u * nv + j + 1] * f + 0.5;
    }

    walk[0] = 0;
    for (let u = 0; u < nu - 1; u++) {
      const a = u * 3;
      const b = a + 3;
      const run = Math.hypot(line[b] - line[a], line[b + 1] - line[a + 1], line[b + 2] - line[a + 2]);
      walk[u + 1] = walk[u] + run * (pack[u + 1] + pack[u]) * 0.5;
    }

    const totalWalk = walk[nu - 1];
    const count = Math.floor(totalWalk / (size * ADVANCE));
    if (count >= 1) {
      for (let c = 0; c < count; c++) {
        const at = ((c + 0.5) / count) * totalWalk;
        const uVal = interp1(at, walk, Array.from({ length: nu }, (_, idx) => idx));
        const sc = size / interpIdx(uVal, pack);
        const room = Math.floor(interpIdx(uVal, here));
        const prevRoom = Math.floor(interpIdx(uVal, below));
        if (room > prevRoom) {
          outU.push(uVal);
          outV.push(v);
          outScale.push(sc);
          outRow.push(row);
        }
      }
    }
    below.set(here);
  }
  return { u: outU, v: outV, scale: outScale, row: outRow };
}

function layRows(data, sheetBase, nu, nv, size, density) {
  const midU = Math.floor(nu / 2);
  const spineRise = new Float64Array(nv);
  spineRise[0] = 0;
  for (let v = 0; v < nv - 1; v++) {
    const a = sheetBase + (midU * nv + v) * 3;
    const b = a + 3;
    spineRise[v + 1] = spineRise[v] + Math.hypot(data[b] - data[a], data[b + 1] - data[a + 1], data[b + 2] - data[a + 2]);
  }
  const totalRise = spineRise[nv - 1];
  const rows = Math.max(Math.floor(totalRise * density / (size * LEADING)), 2);
  const vIdx = new Float64Array(nv);
  for (let v = 0; v < nv; v++) vIdx[v] = v;
  const uIdx = Array.from({ length: nu }, (_, idx) => idx);
  const line = new Float64Array(nu * 3);
  const walk = new Float64Array(nu);

  const outU = [], outV = [], outScale = [], outRow = [];
  for (let row = 0; row < rows; row++) {
    const h = ((row + 0.5) / rows) * totalRise;
    const v = interp1(h, spineRise, vIdx);
    const j = Math.min(Math.floor(v), nv - 2);
    const f = v - j;
    const omf = 1 - f;
    for (let u = 0; u < nu; u++) {
      const p0 = sheetBase + (u * nv + j) * 3;
      const p1 = p0 + 3;
      line[u * 3] = data[p0] * omf + data[p1] * f;
      line[u * 3 + 1] = data[p0 + 1] * omf + data[p1 + 1] * f;
      line[u * 3 + 2] = data[p0 + 2] * omf + data[p1 + 2] * f;
    }
    walk[0] = 0;
    for (let u = 0; u < nu - 1; u++) {
      const a = u * 3, b = a + 3;
      walk[u + 1] = walk[u] + Math.hypot(line[b] - line[a], line[b + 1] - line[a + 1], line[b + 2] - line[a + 2]);
    }
    const totalWalk = walk[nu - 1];
    const count = Math.max(Math.floor(totalWalk * density / (size * ADVANCE)), 1);
    for (let c = 0; c < count; c++) {
      const at = ((c + 0.5) / count) * totalWalk;
      outU.push(interp1(at, walk, uIdx));
      outV.push(v);
      outScale.push(size / density);
      outRow.push(row);
    }
  }
  return { u: outU, v: outV, scale: outScale, row: outRow };
}

function laySingle(stack, firstRow, run = 48) {
  const { n, nu, nv, data } = stack;
  const midU = Math.floor(nu / 2);
  const outU = [], outV = [], outScale = [], outRow = [];
  for (let k = 0; k < n; k++) {
    const a = (k * nu * nv + midU * nv) * 3;
    const b = (k * nu * nv + midU * nv + (nv - 1)) * 3;
    const h = Math.hypot(data[b] - data[a], data[b + 1] - data[a + 1], data[b + 2] - data[a + 2]);
    outU.push((nu - 1) / 2);
    outV.push((nv - 1) / 2);
    outScale.push(h);
    outRow.push(firstRow + Math.floor(k / run));
  }
  return { u: outU, v: outV, scale: outScale, row: outRow };
}

export class Typeset {
  constructor(parts, rest, births) {
    this.shapes = {};
    this.partOffsets = [];
    let offset = 0;
    let rowBase = 0;

    const uList = [];
    const vList = [];
    const scaleList = [];
    const rowList = [];
    const baseList = [];
    const nvList = [];
    const nuList = [];
    const partList = [];

    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      const stack = rest[part.name];
      const { n, nu, nv, data } = stack;
      this.shapes[part.name] = { n, nu, nv, offset, count: n * nu * nv };
      this.partOffsets.push(offset);

      if (part.single) {
        const res = laySingle(stack, rowBase);
        let maxR = rowBase;
        for (let i = 0; i < res.u.length; i++) {
          uList.push(res.u[i]);
          vList.push(res.v[i]);
          scaleList.push(res.scale[i]);
          rowList.push(res.row[i]);
          if (res.row[i] > maxR) maxR = res.row[i];
          baseList.push(offset + i * nu * nv);
          nuList.push(nu);
          nvList.push(nv);
          partList.push(index);
        }
        rowBase = maxR + 1;
        offset += n * nu * nv;
        continue;
      }

      const bend = part.even ? null : curvature(stack);
      for (let k = 0; k < n; k++) {
        const sheetBase = k * nu * nv * 3;
        const bendBase = k * nu * nv;
        const res = part.even
          ? layRows(data, sheetBase, nu, nv, part.glyph, part.density)
          : layText(data, sheetBase, nu, nv, part.glyph, part.density, bend, bendBase, part.thin);
        if (res.u.length === 0) continue;
        let maxR = 0;
        for (let i = 0; i < res.u.length; i++) {
          uList.push(res.u[i]);
          vList.push(res.v[i]);
          scaleList.push(res.scale[i]);
          rowList.push(res.row[i] + rowBase);
          if (res.row[i] > maxR) maxR = res.row[i];
          baseList.push(offset + k * nu * nv);
          nuList.push(nu);
          nvList.push(nv);
          partList.push(index);
        }
        rowBase += maxR + 1;
      }
      offset += n * nu * nv;
    }

    this.totalVertices = offset;
    this.count = uList.length;
    this.scale = new Float32Array(this.count);
    this.row = new Int32Array(this.count);
    this.part = new Int32Array(this.count);
    this.corner = new Uint32Array(this.count * 4);
    this.weight = new Float32Array(this.count * 4);
    // For GPU bilinear corner + tangent/normal lookup:
    this.gridUV = new Float32Array(this.count * 4); // [base, nv, fu, fv]

    // Flatten births
    const flatBirths = new Float32Array(this.totalVertices);
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      flatBirths.set(births[p.name], this.partOffsets[i]);
    }
    this.vertexBirth = flatBirths;

    const starts = [];
    this.column = new Int32Array(this.count);

    for (let idx = 0; idx < this.count; idx++) {
      const u = uList[idx];
      const v = vList[idx];
      const nu = nuList[idx];
      const nv = nvList[idx];
      const iu = Math.min(Math.floor(u), nu - 2);
      const iv = Math.min(Math.floor(v), nv - 2);
      const fu = u - iu;
      const fv = v - iv;
      const c00 = baseList[idx] + iu * nv + iv;
      const c01 = c00 + 1;
      const c10 = c00 + nv;
      const c11 = c10 + 1;

      this.corner[idx * 4] = c00;
      this.corner[idx * 4 + 1] = c01;
      this.corner[idx * 4 + 2] = c10;
      this.corner[idx * 4 + 3] = c11;

      this.weight[idx * 4] = (1 - fu) * (1 - fv);
      this.weight[idx * 4 + 1] = (1 - fu) * fv;
      this.weight[idx * 4 + 2] = fu * (1 - fv);
      this.weight[idx * 4 + 3] = fu * fv;

      this.gridUV[idx * 4] = c00;
      this.gridUV[idx * 4 + 1] = nv;
      this.gridUV[idx * 4 + 2] = fu;
      this.gridUV[idx * 4 + 3] = fv;

      this.scale[idx] = scaleList[idx];
      this.row[idx] = rowList[idx];
      this.part[idx] = partList[idx];

      if (idx === 0 || this.row[idx] !== this.row[idx - 1]) {
        starts.push(idx);
      }
      this.column[idx] = idx - starts[starts.length - 1];
    }
    this.rowStart = new Int32Array(starts);
    this.birth = this.gatherScalar(flatBirths);
  }

  gatherScalar(field) {
    const out = new Float32Array(this.count);
    for (let i = 0; i < this.count; i++) {
      const c = i * 4;
      out[i] =
        field[this.corner[c]] * this.weight[c] +
        field[this.corner[c + 1]] * this.weight[c + 1] +
        field[this.corner[c + 2]] * this.weight[c + 2] +
        field[this.corner[c + 3]] * this.weight[c + 3];
    }
    return out;
  }
}
