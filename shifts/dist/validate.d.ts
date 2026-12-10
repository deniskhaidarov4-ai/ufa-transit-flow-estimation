import type { DriverDay, ShiftRules, ValidationResult } from './types.ts';
import { overlapMinutes } from './time.ts';
export interface ValidateOptions {
    /** Reserved: callers may ask for the score only. The score is always computed today. */
    withOptimization?: boolean;
}
/** The whole day, judged. `valid` is true only when no error finding exists. */
export declare function validateShift(day: DriverDay, rules?: ShiftRules, _options?: ValidateOptions): ValidationResult;
/** Kept exported so a caller can price one candidate break window without a full shift. */
export { overlapMinutes };
