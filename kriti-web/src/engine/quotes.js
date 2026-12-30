/**
 * Real lines of the Python program, in the order of the cues.
 * Matches engine/quotes.py.
 */
import { smooth } from "./geometry.js";

export const PITCH = 14;
export const LEFT = 112;

export class Quotes {
  constructor(timeline, below, sourceFiles, sourceSpans) {
    this.timeline = timeline;
    this.below = below;
    this.spans = timeline.cues.map((cue) => {
      const meta = sourceSpans[cue.name];
      if (!meta) {
        throw new Error(`Missing source span for cue: ${cue.name}`);
      }
      return {
        lines: sourceFiles[meta.file],
        first: meta.first,
        count: meta.count,
      };
    });
  }

  /**
   * Characters of the line active at time t and where they start (px).
   */
  typedLine(t) {
    const { index, k } = this.timeline.at(t);
    const { lines, first, count } = this.spans[index];
    const line = Math.min(k * 1.06, 1.0) * (count - 1);
    const whole = Math.floor(line);
    const frac = line - whole;
    let n = first + Math.round(whole + smooth(0.55, 1.0, frac));
    while (n > 1 && lines[n - 1].replaceAll(" ", "").length < 6) {
      n -= 1;
    }
    const text = lines[n - 1] ?? "#";
    const chars = [];
    const xs = [];
    for (let i = 0; i < text.length; i++) {
      if (text[i] !== " ") {
        chars.push(text[i]);
        xs.push(LEFT + (i + 0.5) * PITCH);
      }
    }
    return {
      text: chars.join(""),
      x: xs,
      y: this.below,
      lineNumber: n,
      raw: text.trim(),
    };
  }
}
