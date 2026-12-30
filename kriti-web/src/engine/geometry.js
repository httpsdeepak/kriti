/**
 * Geometry generation: every object is a set of curved sheets.
 *
 * A sheet stack is a flat Float32Array representing P[n, nu, nv, 3]:
 * n sheets, each a grid of 3D points. Axis u is the direction text runs,
 * axis v stacks rows. Stored with v varying fastest, then u, then n,
 * matching NumPy C-order layout.
 */

export class Part {
  constructor(name, material, opts = {}) {
    this.name = name;
    this.material = material;
    this.glyph = opts.glyph ?? 0.034;
    this.density = opts.density ?? 1.0;
    this.lift = opts.lift ?? 1.0;
    this.gloss = opts.gloss ?? 0.0;
    this.relief = opts.relief ?? 0.0;
    this.single = opts.single ?? false;
    this.thin = opts.thin ?? false;
    this.even = opts.even ?? false;
    this.ramp = opts.ramp ?? 0.0;
    this.chars = opts.chars ?? "";
  }
}

export class SheetStack {
  /**
   * @param {number} n
   * @param {number} nu
   * @param {number} nv
   * @param {Float32Array} [data] length n * nu * nv * 3
   */
  constructor(n, nu, nv, data) {
    this.n = n;
    this.nu = nu;
    this.nv = nv;
    this.count = n * nu * nv;
    this.data = data ?? new Float32Array(this.count * 3);
  }
}

export function lerp(a, b, k) {
  return a + (b - a) * k;
}

export function smooth(a, b, x) {
  const t = (x - a) / (b - a);
  const k = t < 0 ? 0 : t > 1 ? 1 : t;
  return k * k * (3 - 2 * k);
}

export function linspace(start, stop, num) {
  const out = new Float64Array(num);
  if (num === 1) {
    out[0] = start;
    return out;
  }
  const step = (stop - start) / (num - 1);
  for (let i = 0; i < num; i++) out[i] = start + i * step;
  return out;
}

export function unit3(x, y, z) {
  const len = Math.max(Math.hypot(x, y, z), 1e-9);
  return [x / len, y / len, z / len];
}

export function cross3(ax, ay, az, bx, by, bz) {
  return [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
}

/**
 * Matches numpy.gradient(arr, axis) on a 1D slice with unit spacing:
 * forward diff at 0, central diff in interior, backward diff at end.
 */
function gradIndices(i, len) {
  if (len <= 1) return [0, 0, 1];
  if (i === 0) return [0, 1, 1];
  if (i === len - 1) return [len - 2, len - 1, 1];
  return [i - 1, i + 1, 2];
}

/**
 * Sweep a circle along path (Float32Array of length nu*3);
 * returns a SheetStack(1, nu, sides).
 */
export function tube(path, radiusArr, sides = 18) {
  const nu = path.length / 3;
  const out = new Float32Array(nu * sides * 3);
  const angles = linspace(0, 2 * Math.PI, sides);
  const cosA = new Float64Array(sides);
  const sinA = new Float64Array(sides);
  for (let s = 0; s < sides; s++) {
    cosA[s] = Math.cos(angles[s]);
    sinA[s] = Math.sin(angles[s]);
  }
  for (let i = 0; i < nu; i++) {
    const [i0, i1, div] = gradIndices(i, nu);
    const txRaw = (path[i1 * 3] - path[i0 * 3]) / div;
    const tyRaw = (path[i1 * 3 + 1] - path[i0 * 3 + 1]) / div;
    const tzRaw = (path[i1 * 3 + 2] - path[i0 * 3 + 2]) / div;
    const [tx, ty, tz] = unit3(txRaw, tyRaw, tzRaw);
    const hx = Math.abs(tx) > 0.9 ? 0.0 : 1.0;
    const hy = Math.abs(tx) > 0.9 ? 1.0 : 0.0;
    const [sxRaw, syRaw, szRaw] = cross3(tx, ty, tz, hx, hy, 0.0);
    const [sx, sy, sz] = unit3(sxRaw, syRaw, szRaw);
    const [ox, oy, oz] = cross3(tx, ty, tz, sx, sy, sz);
    const px = path[i * 3];
    const py = path[i * 3 + 1];
    const pz = path[i * 3 + 2];
    const r = typeof radiusArr === "number" ? radiusArr : radiusArr[i];
    const base = i * sides * 3;
    for (let s = 0; s < sides; s++) {
      const c = cosA[s] * r;
      const sn = sinA[s] * r;
      out[base + s * 3] = px + c * sx + sn * ox;
      out[base + s * 3 + 1] = py + c * sy + sn * oy;
      out[base + s * 3 + 2] = pz + c * sz + sn * oz;
    }
  }
  return new SheetStack(1, nu, sides, out);
}

/**
 * Unit tangent and normal at every grid point of a SheetStack.
 * Writes directly into pre-allocated tanOut and nrmOut if provided.
 */
export function frames(stack, tanOut, nrmOut) {
  const { n, nu, nv, data } = stack;
  const total = n * nu * nv * 3;
  const T = tanOut ?? new Float32Array(total);
  const N = nrmOut ?? new Float32Array(total);
  const uStride = nv * 3;
  const nStride = nu * uStride;

  for (let k = 0; k < n; k++) {
    const kBase = k * nStride;
    for (let u = 0; u < nu; u++) {
      const [u0, u1, uDiv] = gradIndices(u, nu);
      const uBase = kBase + u * uStride;
      const u0Base = kBase + u0 * uStride;
      const u1Base = kBase + u1 * uStride;
      for (let v = 0; v < nv; v++) {
        const [v0, v1, vDiv] = gradIndices(v, nv);
        const v3 = v * 3;
        const dux = (data[u1Base + v3] - data[u0Base + v3]) / uDiv;
        const duy = (data[u1Base + v3 + 1] - data[u0Base + v3 + 1]) / uDiv;
        const duz = (data[u1Base + v3 + 2] - data[u0Base + v3 + 2]) / uDiv;

        const v0Base = uBase + v0 * 3;
        const v1Base = uBase + v1 * 3;
        const dvx = (data[v1Base] - data[v0Base]) / vDiv;
        const dvy = (data[v1Base + 1] - data[v0Base + 1]) / vDiv;
        const dvz = (data[v1Base + 2] - data[v0Base + 2]) / vDiv;

        const tLen = Math.max(Math.hypot(dux, duy, duz), 1e-9);
        const idx = uBase + v3;
        T[idx] = dux / tLen;
        T[idx + 1] = duy / tLen;
        T[idx + 2] = duz / tLen;

        const nx = duy * dvz - duz * dvy;
        const ny = duz * dvx - dux * dvz;
        const nz = dux * dvy - duy * dvx;
        const nLen = Math.max(Math.hypot(nx, ny, nz), 1e-9);
        N[idx] = nx / nLen;
        N[idx + 1] = ny / nLen;
        N[idx + 2] = nz / nLen;
      }
    }
  }
  return { T, N };
}

/**
 * How fast the normal turns per unit of length, per vertex.
 * Returns Float32Array of length n * nu * nv.
 */
export function curvature(stack) {
  const { n, nu, nv, data } = stack;
  const { N } = frames(stack);
  const bend = new Float32Array(n * nu * nv);
  const uStride = nv * 3;
  const nStride = nu * uStride;

  for (let k = 0; k < n; k++) {
    const kBase = k * nStride;
    const bBase = k * nu * nv;
    for (let u = 0; u < nu; u++) {
      const [u0, u1, uDiv] = gradIndices(u, nu);
      const uBase = kBase + u * uStride;
      const u0Base = kBase + u0 * uStride;
      const u1Base = kBase + u1 * uStride;
      for (let v = 0; v < nv; v++) {
        const [v0, v1, vDiv] = gradIndices(v, nv);
        const v3 = v * 3;

        // axis u
        const dnxU = (N[u1Base + v3] - N[u0Base + v3]) / uDiv;
        const dnyU = (N[u1Base + v3 + 1] - N[u0Base + v3 + 1]) / uDiv;
        const dnzU = (N[u1Base + v3 + 2] - N[u0Base + v3 + 2]) / uDiv;
        const dpxU = (data[u1Base + v3] - data[u0Base + v3]) / uDiv;
        const dpyU = (data[u1Base + v3 + 1] - data[u0Base + v3 + 1]) / uDiv;
        const dpzU = (data[u1Base + v3 + 2] - data[u0Base + v3 + 2]) / uDiv;
        const bU = Math.hypot(dnxU, dnyU, dnzU) / Math.max(Math.hypot(dpxU, dpyU, dpzU), 1e-3);

        // axis v
        const v0Base = uBase + v0 * 3;
        const v1Base = uBase + v1 * 3;
        const dnxV = (N[v1Base] - N[v0Base]) / vDiv;
        const dnyV = (N[v1Base + 1] - N[v0Base + 1]) / vDiv;
        const dnzV = (N[v1Base + 2] - N[v0Base + 2]) / vDiv;
        const dpxV = (data[v1Base] - data[v0Base]) / vDiv;
        const dpyV = (data[v1Base + 1] - data[v0Base + 1]) / vDiv;
        const dpzV = (data[v1Base + 2] - data[v0Base + 2]) / vDiv;
        const bV = Math.hypot(dnxV, dnyV, dnzV) / Math.max(Math.hypot(dpxV, dpyV, dpzV), 1e-3);

        bend[bBase + u * nv + v] = bU + bV;
      }
    }
  }
  return bend;
}

/**
 * Triangle index buffer for a stack of n grids.
 */
export function triangles(n, nu, nv, base = 0) {
  const quadCount = n * (nu - 1) * (nv - 1);
  const idx = new Uint32Array(quadCount * 6);
  let p = 0;
  for (let k = 0; k < n; k++) {
    const kBase = base + k * nu * nv;
    for (let u = 0; u < nu - 1; u++) {
      const rowA = kBase + u * nv;
      const rowB = rowA + nv;
      for (let v = 0; v < nv - 1; v++) {
        const a = rowA + v;
        const b = rowB + v;
        const c = rowB + v + 1;
        const d = rowA + v + 1;
        idx[p++] = a;
        idx[p++] = b;
        idx[p++] = c;
        idx[p++] = a;
        idx[p++] = c;
        idx[p++] = d;
      }
    }
  }
  return idx;
}
