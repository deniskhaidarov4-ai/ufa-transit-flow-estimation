import type { ShiftRules } from './types.ts';
/** The city and suburban preset: the regulation's own numbers. */
export declare const defaultCitySuburbanRules: ShiftRules;
/**
 * The general preset: a driving break is one uninterrupted block of the full length, so
 * parts below 45 min do not count. It exists to prove the rules are data, not code.
 */
export declare const defaultGeneralRules: ShiftRules;
/**
 * Reject a rules object that cannot describe a legal day. Returns the problems; the
 * caller decides whether to throw. Checks only structure and internal order, never the
 * real-world truth of a number the owner typed.
 */
export declare function rulesProblems(rules: unknown): string[];
/** Throw a RangeError when the rules cannot describe a legal day. */
export declare function assertValidRules(rules: unknown): asserts rules is ShiftRules;
