// The break-placement score. Pure: it only measures overlap between rests and peaks.

import type { Optimization, PeakPeriod } from './types.ts';
import { overlapMinutes, type MinuteInterval } from './time.ts';

export interface RestWindow extends MinuteInterval {}

/** Total break time in and out of peak, and the difference (higher is better). */
export function scoreBreakPlacement(rests: RestWindow[], peaks: MinuteInterval[]): Optimization {
  let peakBreakMinutes = 0;
  let totalBreakMinutes = 0;
  for (const rest of rests) {
    const minutes = Math.max(0, rest.end - rest.start);
    totalBreakMinutes += minutes;
    let inPeak = 0;
    for (const peak of peaks) {
      inPeak += overlapMinutes(rest, peak);
    }
    // A rest can touch two peaks; the union is what matters, and peaks do not overlap by
    // contract. Clamp so a malformed input cannot count a minute twice.
    peakBreakMinutes += Math.min(minutes, inPeak);
  }
  return {
    peakBreakMinutes,
    offPeakBreakMinutes: totalBreakMinutes - peakBreakMinutes,
    score: totalBreakMinutes - 2 * peakBreakMinutes,
  };
}

/** Peaks are given against the same clock as the shift; parse once, ignore empties. */
export function toMinuteIntervals(peaks: PeakPeriod[] | undefined, parse: (iso: string) => number): MinuteInterval[] {
  const out: MinuteInterval[] = [];
  for (const peak of peaks ?? []) {
    const start = parse(peak.start);
    const end = parse(peak.end);
    if (end > start) out.push({ start, end });
  }
  return out;
}
