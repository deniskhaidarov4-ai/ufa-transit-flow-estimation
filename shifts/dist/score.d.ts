import type { Optimization, PeakPeriod } from './types.ts';
import { type MinuteInterval } from './time.ts';
export interface RestWindow extends MinuteInterval {
}
/** Total break time in and out of peak, and the difference (higher is better). */
export declare function scoreBreakPlacement(rests: RestWindow[], peaks: MinuteInterval[]): Optimization;
/** Peaks are given against the same clock as the shift; parse once, ignore empties. */
export declare function toMinuteIntervals(peaks: PeakPeriod[] | undefined, parse: (iso: string) => number): MinuteInterval[];
