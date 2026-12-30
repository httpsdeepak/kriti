/**
 * Perspective camera with a movable optical centre, matching engine/camera.py.
 * Also supports an interactive orbit/zoom offset layered on top of the
 * episode's animated camera.
 */
import { unit3, cross3 } from "./geometry.js";

export class Camera {
  constructor(width, height, centerY, fov = 26.0) {
    this.width = width;
    this.height = height;
    this.centerX = width / 2;
    this.centerY = centerY;
    this.fov = fov;
    this.focal = (height / 2) / Math.tan((fov * Math.PI) / 180 / 2);
    this.eye = new Float32Array(3);
    this.right = new Float32Array(3);
    this.up = new Float32Array(3);
    this.forward = new Float32Array(3);
    this.target = new Float32Array(3);
    this.vp = new Float32Array(16); // column-major for WebGL2
    this.distance = 9.0;
    this.look([0, 0, 9], [0, 0, 0], 0);
  }

  resize(width, height, centerY = height / 2) {
    this.width = width;
    this.height = height;
    this.centerX = width / 2;
    this.centerY = centerY;
    this.focal = (height / 2) / Math.tan((this.fov * Math.PI) / 180 / 2);
  }

  look(eye, target, roll = 0.0) {
    this.eye[0] = eye[0];
    this.eye[1] = eye[1];
    this.eye[2] = eye[2];
    this.target[0] = target[0];
    this.target[1] = target[1];
    this.target[2] = target[2];

    const dx = target[0] - eye[0];
    const dy = target[1] - eye[1];
    const dz = target[2] - eye[2];
    this.distance = Math.hypot(dx, dy, dz);

    const [fx, fy, fz] = unit3(dx, dy, dz);
    const upX = Math.sin(roll);
    const upY = Math.cos(roll);
    const [rxRaw, ryRaw, rzRaw] = cross3(fx, fy, fz, upX, upY, 0.0);
    const [rx, ry, rz] = unit3(rxRaw, ryRaw, rzRaw);
    const [ux, uy, uz] = cross3(rx, ry, rz, fx, fy, fz);

    this.forward[0] = fx; this.forward[1] = fy; this.forward[2] = fz;
    this.right[0] = rx;   this.right[1] = ry;   this.right[2] = rz;
    this.up[0] = ux;      this.up[1] = uy;      this.up[2] = uz;
  }

  /**
   * Computes column-major 4x4 view-projection matrix matching Camera.view_projection.
   */
  viewProjection(near = 0.5, far = 40.0) {
    const r = this.right;
    const u = this.up;
    const f = this.forward;
    const e = this.eye;

    // view matrix rows:
    // row 0: r, -dot(r, e)
    // row 1: u, -dot(u, e)
    // row 2: -f, dot(f, e)
    const tx = -(r[0] * e[0] + r[1] * e[1] + r[2] * e[2]);
    const ty = -(u[0] * e[0] + u[1] * e[1] + u[2] * e[2]);
    const tz = f[0] * e[0] + f[1] * e[1] + f[2] * e[2];

    const p00 = (2 * this.focal) / this.width;
    const p11 = (2 * this.focal) / this.height;
    const p12 = -(1 - (2 * this.centerY) / this.height);
    const p22 = (far + near) / (near - far);
    const p23 = (2 * far * near) / (near - far);

    // Multiply proj * view and store column-major in this.vp
    // col 0 (x):
    const out = this.vp;
    out[0] = p00 * r[0];
    out[1] = p11 * u[0] + p12 * -f[0];
    out[2] = p22 * -f[0];
    out[3] = f[0];

    // col 1 (y):
    out[4] = p00 * r[1];
    out[5] = p11 * u[1] + p12 * -f[1];
    out[6] = p22 * -f[1];
    out[7] = f[1];

    // col 2 (z):
    out[8] = p00 * r[2];
    out[9] = p11 * u[2] + p12 * -f[2];
    out[10] = p22 * -f[2];
    out[11] = f[2];

    // col 3 (w):
    out[12] = p00 * tx;
    out[13] = p11 * ty + p12 * tz;
    out[14] = p22 * tz + p23;
    out[15] = -tz;
    return out;
  }
}

/**
 * Applies user orbit yaw/pitch and zoom scale on top of an episode camera call.
 */
export function applyOrbit(eye, target, yaw, pitch, zoom) {
  let dx = eye[0] - target[0];
  let dy = eye[1] - target[1];
  let dz = eye[2] - target[2];
  const dist = Math.hypot(dx, dy, dz);
  const baseYaw = Math.atan2(dx, dz);
  const horiz = Math.hypot(dx, dz);
  const basePitch = Math.atan2(dy, Math.max(horiz, 1e-9));

  const newYaw = baseYaw + yaw;
  const maxPitch = Math.PI * 0.47;
  const newPitch = Math.max(-maxPitch, Math.min(maxPitch, basePitch + pitch));
  const newDist = Math.max(2.5, Math.min(28.0, dist * zoom));

  const cp = Math.cos(newPitch);
  return [
    target[0] + newDist * Math.sin(newYaw) * cp,
    target[1] + newDist * Math.sin(newPitch),
    target[2] + newDist * Math.cos(newYaw) * cp,
  ];
}
