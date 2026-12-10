export type SegmentKind = 'driving' | 'break' | 'otherWork' | 'meal' | 'splitShiftBreak';
export interface Segment {
    kind: SegmentKind;
    start: string;
    end: string;
}
export interface Shift {
    id: string;
    segments: Segment[];
}
export interface PeakPeriod {
    start: string;
    end: string;
}
export interface ShiftContext {
    peakPeriods: PeakPeriod[];
}
export interface RestParts {
    firstPartMinutes: number;
    lastPartMinutes: number;
}
export interface DriverDay {
    shift: Shift;
    /** Start of the driver's next shift. Enables the daily-rest check. */
    nextShiftStart?: string;
    context?: ShiftContext;
    /**
     * Extension to the input model: when the caller knows how the daily rest was split
     * (at home plus at work, for example), the split-rest test can use the parts.
     */
    dailyRestSplit?: RestParts;
}
export interface DrivingBreakRules {
    triggerAfterDrivingMinutes: number;
    totalMinutes: number;
    minPartMinutes: number;
    splittable: boolean;
}
export interface SplitShiftRules {
    enabled: boolean;
    maxBreakStartOffsetMinutes: number;
    maxBreakTotalMinutes: number;
}
export interface MealBreakRules {
    requiredIfShiftExceedsMinutes: number;
    minMinutes: number;
    maxMinutes: number;
    maySplitIfShiftExceedsMinutes: number;
}
export interface DailyRestRules {
    minMinutes: number;
    reducedMinMinutes: number;
    reducedMaxCount: number | null;
    split: {
        firstPartMinMinutes: number;
        lastPartMinMinutes: number;
    };
}
export interface OperationalRules {
    drivingExtensionMaxMinutes: number;
    allowInValidation: boolean;
}
export interface ShiftRules {
    id: string;
    version: string;
    maxShiftMinutes: number;
    maxDrivingMinutes: number;
    maxDrivingMinutesWhenSplitShift: number;
    drivingBreak: DrivingBreakRules;
    splitShift: SplitShiftRules;
    mealBreak: MealBreakRules;
    dailyRest: DailyRestRules;
    operational: OperationalRules;
}
export interface Finding {
    code: string;
    severity: 'error' | 'warning';
    message: string;
    actual: number;
    limit: number;
    segmentIndexes: number[];
}
export interface Metrics {
    shiftMinutes: number;
    drivingMinutes: number;
    drivingBreakMinutes: number;
    drivingBreakParts: number;
    mealMinutes: number;
    splitShiftBreakMinutes: number;
    dailyRestMinutes: number | null;
    reducedRestCount: number;
}
export interface Optimization {
    peakBreakMinutes: number;
    offPeakBreakMinutes: number;
    score: number;
}
export interface ValidationResult {
    valid: boolean;
    findings: Finding[];
    metrics: Metrics;
    optimization: Optimization;
}
