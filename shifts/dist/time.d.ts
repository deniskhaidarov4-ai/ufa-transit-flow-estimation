/** Parse an ISO-8601 timestamp into whole epoch minutes. Throws on a bad string. */
export declare function toEpochMinutes(iso: string): number;
/** "4 h 30 min" / "45 min" / "0 min" — the units a reader checks against the limit. */
export declare function formatMinutes(minutes: number): string;
export interface MinuteInterval {
    start: number;
    end: number;
}
/** Intersection of two half-open intervals, in minutes. Never negative. */
export declare function overlapMinutes(a: MinuteInterval, b: MinuteInterval): number;
