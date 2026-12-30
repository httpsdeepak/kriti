/**
 * KRITI WebGL2 live viewer entry point.
 * Currently wired for Rose (pending approval before porting the other five).
 */
import { BackgroundMusic } from "./engine/music.js?v=3";
import { BASE_HEIGHT, BASE_WIDTH, Studio, detectWebGL2 } from "./engine/renderer.js";
import { Rose } from "./episodes/rose.js";

const EPISODES = {
  rose: () => new Rose(),
};

const QUALITY_PRESETS = {
  high:     { scale: 1.0,  oversample: 2, shadowSize: 2048, glyphKeep: 1.0  },
  balanced: { scale: 0.75, oversample: 1, shadowSize: 1536, glyphKeep: 1.0  },
  low:      { scale: 0.55, oversample: 1, shadowSize: 1024, glyphKeep: 0.72 },
};

const canvas = document.getElementById("gl-canvas");
const loadingEl = document.getElementById("loading");
const loadingText = document.getElementById("loading-text");
const errorBanner = document.getElementById("error-banner");
const errorMessage = document.getElementById("error-message");
const metaGlyphs = document.getElementById("meta-glyphs");
const fpsBadge = document.getElementById("fps-badge");
const cueStatus = document.getElementById("cue-status");
const cueLine = document.getElementById("cue-line");
const btnPlay = document.getElementById("btn-play");
const btnRestart = document.getElementById("btn-restart");
const btnResetCam = document.getElementById("btn-reset-cam");
const btnSound = document.getElementById("btn-sound");
const bgMusicEl = document.getElementById("bg-music");

// Start loading/playing background MP3 as early as possible on page load
const music = new BackgroundMusic(bgMusicEl, "audio/background.mp3");

function updateSoundBtn() {
  if (!btnSound) return;
  if (music.muted) {
    btnSound.textContent = "Sound off";
    btnSound.classList.remove("playing");
    btnSound.classList.add("muted");
  } else if (music.blocked && music.audio.paused) {
    btnSound.textContent = "Tap for sound";
    btnSound.classList.remove("playing");
    btnSound.classList.add("muted");
  } else {
    btnSound.textContent = "Sound on";
    btnSound.classList.add("playing");
    btnSound.classList.remove("muted");
  }
}

music.onChange(updateSoundBtn);
updateSoundBtn();
music.tryPlay();

const unlockOnce = async (e) => {
  if (e && btnSound && btnSound.contains(e.target)) return;
  if (!music.muted && music.playing && music.audio.paused) {
    await music.tryPlay();
  }
};
window.addEventListener("pointerdown", unlockOnce, { passive: true });
window.addEventListener("touchstart", unlockOnce, { passive: true });
window.addEventListener("keydown", unlockOnce, { passive: true });

if (btnSound) {
  btnSound.addEventListener("click", async (e) => {
    e.stopPropagation();
    await music.toggleMute();
  });
}
const scrubber = document.getElementById("scrubber");
const timeReadout = document.getElementById("time-readout");
const qualitySelect = document.getElementById("quality-select");
const currentYearEl = document.getElementById("currentYear");
if (currentYearEl) currentYearEl.textContent = String(new Date().getFullYear());

function showError(msg) {
  loadingEl.classList.add("hidden");
  errorMessage.textContent = msg;
  errorBanner.classList.remove("hidden");
}

function isMobileDevice() {
  return (
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
    window.matchMedia("(pointer: coarse)").matches
  );
}

async function boot() {
  const caps = detectWebGL2(canvas);
  if (!caps.ok) {
    showError(caps.error);
    return;
  }

  const gl = caps.gl;
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    showError("WebGL2 context was lost. Please reload the page.");
  });

  // Read optional query parameters (?t=9.5&paused=1&quality=high) for deterministic preview/compare
  const params = new URLSearchParams(window.location.search);
  const startTime = params.has("t") ? Math.max(0, parseFloat(params.get("t")) || 0) : 0;
  let playing = params.get("paused") !== "1";
  let qualityMode = params.get("quality") || "auto";
  if (qualitySelect) qualitySelect.value = qualityMode;

  const isMobile = isMobileDevice();
  let currentTier = qualityMode === "auto" ? (isMobile ? "balanced" : "high") : qualityMode;
  if (!QUALITY_PRESETS[currentTier]) currentTier = "high";

  const preset = QUALITY_PRESETS[currentTier];
  const initW = Math.round(BASE_WIDTH * preset.scale);
  const initH = Math.round(BASE_HEIGHT * preset.scale);
  canvas.width = initW;
  canvas.height = initH;

  loadingText.textContent = "Typesetting rose from Python source…";
  const episode = EPISODES.rose();
  const studio = new Studio(gl, caps, episode, {
    width: initW,
    height: initH,
    oversample: preset.oversample,
    shadowSize: preset.shadowSize,
    glyphKeep: preset.glyphKeep,
  });

  loadingText.textContent = "Baking DejaVu Sans Mono font atlas…";
  await studio.loadAtlas("fonts/DejaVuSansMono-Bold.ttf");

  metaGlyphs.textContent = `${studio.text.count.toLocaleString()} glyphs`;
  scrubber.max = String(episode.duration);

  let currentTime = Math.min(startTime, episode.duration);
  let lastFrameMs = performance.now();
  let fpsAccum = 0;
  let fpsFrames = 0;
  let fpsLastReport = performance.now();
  let slowStreak = 0;
  let fastStreak = 0;

  // Expose minimal debug hook for frame capture / verification
  window.__kriti = {
    studio,
    setTime(t, pause = true) {
      currentTime = Math.max(0, Math.min(episode.duration, t));
      if (pause) {
        playing = false;
        btnPlay.textContent = "Play";
        btnPlay.setAttribute("aria-label", "Play");
      }
      renderOnce();
    },
    getStats() {
      return {
        time: currentTime,
        glyphs: studio.text.count,
        vertices: studio.text.totalVertices,
        tier: currentTier,
        width: studio.width,
        height: studio.height,
        ss: studio.ss,
        glyphKeep: studio.glyphKeep,
      };
    },
  };

  function applyQuality(tierName) {
    const p = QUALITY_PRESETS[tierName];
    if (!p) return;
    currentTier = tierName;
    const w = Math.round(BASE_WIDTH * p.scale);
    const h = Math.round(BASE_HEIGHT * p.scale);
    canvas.width = w;
    canvas.height = h;
    studio.glyphKeep = p.glyphKeep;
    studio.allocateRenderTargets(w, h, p.oversample, p.shadowSize);
    renderOnce();
  }

  function updateHud() {
    scrubber.value = currentTime.toFixed(2);
    timeReadout.textContent = `${currentTime.toFixed(2)} / ${episode.duration.toFixed(2)}s`;
    const { cue } = studio.timeline.at(currentTime);
    cueStatus.textContent = cue.status;
    const q = studio.quotes.typedLine(currentTime);
    cueLine.textContent = q.raw ? `${cue.name} · ${q.raw}` : cue.name;
  }

  function renderOnce() {
    studio.renderTime(currentTime);
    updateHud();
  }

  // ---- Controls -----------------------------------------------------------
  function setPlaying(next) {
    playing = next;
    music.setPlaying(playing);
    btnPlay.textContent = playing ? "Pause" : "Play";
    btnPlay.setAttribute("aria-label", playing ? "Pause" : "Play");
    if (playing) lastFrameMs = performance.now();
  }
  setPlaying(playing);

  btnPlay.addEventListener("click", () => {
    if (!playing && currentTime >= episode.duration - 0.01) {
      currentTime = 0;
    }
    setPlaying(!playing);
  });

  btnRestart.addEventListener("click", () => {
    currentTime = 0;
    music.restartTrack();
    setPlaying(true);
    renderOnce();
  });

  btnResetCam.addEventListener("click", () => {
    studio.orbit.yaw = 0;
    studio.orbit.pitch = 0;
    studio.orbit.zoom = 1.0;
    renderOnce();
  });

  scrubber.addEventListener("input", () => {
    currentTime = parseFloat(scrubber.value);
    music.reset();
    renderOnce();
  });

  qualitySelect.addEventListener("change", () => {
    qualityMode = qualitySelect.value;
    if (qualityMode === "auto") {
      slowStreak = 0;
      fastStreak = 0;
      applyQuality(isMobile ? "balanced" : "high");
    } else {
      applyQuality(qualityMode);
    }
  });

  // ---- Pointer orbit & zoom (mouse + touch) -------------------------------
  const activePointers = new Map();
  let lastPinchDist = null;

  canvas.addEventListener("pointerdown", (e) => {
    canvas.setPointerCapture(e.pointerId);
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (activePointers.size === 2) {
      const pts = [...activePointers.values()];
      lastPinchDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }
  });

  canvas.addEventListener("pointermove", (e) => {
    if (!activePointers.has(e.pointerId)) return;
    const prev = activePointers.get(e.pointerId);
    const curr = { x: e.clientX, y: e.clientY };
    activePointers.set(e.pointerId, curr);

    if (activePointers.size === 1) {
      const dx = curr.x - prev.x;
      const dy = curr.y - prev.y;
      studio.orbit.yaw -= dx * 0.007;
      studio.orbit.pitch += dy * 0.006;
      studio.orbit.pitch = Math.max(-1.1, Math.min(1.1, studio.orbit.pitch));
      if (!playing) renderOnce();
    } else if (activePointers.size === 2) {
      const pts = [...activePointers.values()];
      const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      if (lastPinchDist && dist > 1) {
        studio.orbit.zoom = Math.max(0.45, Math.min(2.6, studio.orbit.zoom * (lastPinchDist / dist)));
        if (!playing) renderOnce();
      }
      lastPinchDist = dist;
    }
  });

  function endPointer(e) {
    activePointers.delete(e.pointerId);
    if (activePointers.size < 2) lastPinchDist = null;
  }
  canvas.addEventListener("pointerup", endPointer);
  canvas.addEventListener("pointercancel", endPointer);

  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const factor = Math.exp(e.deltaY * 0.0012);
      studio.orbit.zoom = Math.max(0.45, Math.min(2.6, studio.orbit.zoom * factor));
      if (!playing) renderOnce();
    },
    { passive: false }
  );

  canvas.addEventListener("dblclick", () => {
    studio.orbit.yaw = 0;
    studio.orbit.pitch = 0;
    studio.orbit.zoom = 1.0;
    if (!playing) renderOnce();
  });

  // Render first frame & reveal
  renderOnce();
  loadingEl.classList.add("hidden");

  // ---- Main loop with adaptive FPS governor -------------------------------
  function tick(now) {
    const dtMs = now - lastFrameMs;
    lastFrameMs = now;
    const dtSec = Math.min(dtMs / 1000, 0.1);

    if (playing) {
      currentTime += dtSec;
      if (currentTime >= episode.duration) {
        currentTime = currentTime % episode.duration;
        music.reset();
      }
      music.update(currentTime);
      studio.renderTime(currentTime);
      updateHud();

      fpsAccum += dtMs;
      fpsFrames += 1;
      if (now - fpsLastReport >= 500 && fpsFrames > 0) {
        const avgMs = fpsAccum / fpsFrames;
        const fps = Math.round(1000 / Math.max(avgMs, 1));
        fpsBadge.textContent = `${fps} fps · ${currentTier}`;
        fpsAccum = 0;
        fpsFrames = 0;
        fpsLastReport = now;

        // Auto quality governor: step down if sustained below ~32 fps (laptop) or ~24 fps (phone)
        if (qualityMode === "auto") {
          const targetMin = isMobile ? 26 : 36;
          if (fps < targetMin) {
            slowStreak += 1;
            fastStreak = 0;
            if (slowStreak >= 3) {
              slowStreak = 0;
              if (currentTier === "high") applyQuality("balanced");
              else if (currentTier === "balanced") applyQuality("low");
            }
          } else if (fps >= 55 && currentTier !== "high" && !isMobile) {
            fastStreak += 1;
            slowStreak = 0;
            if (fastStreak >= 8 && currentTier === "low") applyQuality("balanced");
          } else {
            slowStreak = 0;
            fastStreak = 0;
          }
        }
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);
}

boot().catch((err) => {
  console.error(err);
  showError(`Initialization failed: ${err.message}`);
});
