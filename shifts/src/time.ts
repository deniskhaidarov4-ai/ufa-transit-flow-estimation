// Timestamps -> integer epoch minutes. One conversion, used for shifts and for peak
// periods, so the two always land in the same frame.

/** Parse an ISO-8601 timestamp into whole epoch minutes. Throws on a bad string. */
export function toEpochMinutes(iso: string): number {
  if (typeof iso !== 'string' || iso.trim() === '') throw new Error('a timestamp is missing');
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`not an ISO-8601 timestamp: ${iso}`);
  return Math.round(ms / 60000);
}

/** "4 h 30 min" / "45 min" / "0 min" — the units a reader checks against the limit. */
export function formatMinutes(minutes: number): string {
  const value = Math.round(minutes);
  if (value < 60) return `${value} min`;
  const hours = Math.floor(value / 60);
  const rest = value % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
}

export interface MinuteInterval {
  start: number;
  end: number;
}

/** Intersection of two half-open intervals, in minutes. Never negative. */
export function overlapMinutes(a: MinuteInterval, b: MinuteInterval): number {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}
