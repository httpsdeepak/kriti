/**
 * Timeline: which function is being quoted, and when.
 * Matches engine/timeline.py.
 */
export class Cue {
  constructor(start, name, status) {
    this.start = start;
    this.name = name;     // key matching the real Python function span
    this.status = status; // what it is doing
  }
}

export class Timeline {
  constructor(cues, duration = 15.0, fps = 30) {
    this.cues = [...cues].sort((a, b) => a.start - b.start);
    this.duration = duration;
    this.fps = fps;
    this.frames = Math.round(duration * fps);
  }

  at(t) {
    let index = 0;
    for (let i = 0; i < this.cues.length; i++) {
      if (t >= this.cues[i].start) index = i;
    }
    const start = this.cues[index].start;
    const end = index + 1 < this.cues.length ? this.cues[index + 1].start : this.duration;
    const k = Math.min(Math.max((t - start) / (end - start), 0.0), 1.0);
    return { index, k, cue: this.cues[index] };
  }
}
