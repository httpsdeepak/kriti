/**
 * Background MP3 music controller for kriti-web.
 * Plays immediately on page load; if the browser blocks unmuted autoplay,
 * automatically starts on the first user gesture (click/tap/key).
 */

export class BackgroundMusic {
  constructor(audioEl, src = "audio/background.mp3") {
    this.audio = audioEl ?? new Audio(src);
    if (!this.audio.src) {
      this.audio.src = src;
    }
    this.audio.loop = true;
    this.audio.preload = "auto";
    this.audio.playsInline = true;
    this.audio.volume = 0.85;
    this.muted = false;
    this.playing = true;
    this.unlocked = false;
    this.blocked = false;

    this.audio.addEventListener("playing", () => {
      this.unlocked = true;
      this.blocked = false;
      this._notify();
    });
    this.audio.addEventListener("pause", () => {
      this._notify();
    });
    this._onChange = null;
  }

  onChange(fn) {
    this._onChange = fn;
  }

  _notify() {
    if (this._onChange) this._onChange();
  }

  isAudiblyPlaying() {
    return !this.muted && this.playing && !this.audio.paused;
  }

  async tryPlay() {
    if (this.muted || !this.playing) return false;
    this.audio.muted = false;
    try {
      await this.audio.play();
      this.unlocked = true;
      this.blocked = false;
      this._notify();
      return true;
    } catch {
      // Browser blocked autoplay until first user interaction
      this.blocked = true;
      this._notify();
      return false;
    }
  }

  async unlock() {
    if (this.muted || !this.playing) return false;
    return this.tryPlay();
  }

  setPlaying(playing) {
    this.playing = playing;
    if (playing && !this.muted) {
      this.tryPlay();
    } else {
      this.audio.pause();
      this._notify();
    }
  }

  async toggleMute() {
    if (this.blocked && !this.muted) {
      // First click after autoplay block should start playing, not mute
      await this.tryPlay();
      return this.muted;
    }
    this.muted = !this.muted;
    this.audio.muted = this.muted;
    if (this.muted) {
      this.audio.pause();
    } else if (this.playing) {
      await this.tryPlay();
    }
    this._notify();
    return this.muted;
  }

  restartTrack() {
    try {
      this.audio.currentTime = 0;
    } catch {
      // Ignore if metadata isn't loaded yet
    }
    if (this.playing && !this.muted) {
      this.tryPlay();
    }
  }

  // No-op hooks kept for compatibility with timeline loop
  update() {}
  reset() {}
}
