export declare const shiftRulesJsonSchema: {
    readonly $schema: "https://json-schema.org/draft/2020-12/schema";
    readonly $id: "https://ufa.example/schemas/shift-rules.schema.json";
    readonly title: "ShiftRules";
    readonly type: "object";
    readonly required: readonly ["id", "version", "maxShiftMinutes", "maxDrivingMinutes", "maxDrivingMinutesWhenSplitShift", "drivingBreak", "splitShift", "mealBreak", "dailyRest", "operational"];
    readonly properties: {
        readonly id: {
            readonly type: "string";
            readonly minLength: 1;
        };
        readonly version: {
            readonly type: "string";
            readonly minLength: 1;
        };
        readonly maxShiftMinutes: {
            readonly type: "integer";
            readonly minimum: 1;
        };
        readonly maxDrivingMinutes: {
            readonly type: "integer";
            readonly minimum: 1;
        };
        readonly maxDrivingMinutesWhenSplitShift: {
            readonly type: "integer";
            readonly minimum: 1;
        };
        readonly drivingBreak: {
            readonly type: "object";
            readonly required: readonly ["triggerAfterDrivingMinutes", "totalMinutes", "minPartMinutes", "splittable"];
            readonly properties: {
                readonly triggerAfterDrivingMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly totalMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly minPartMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly splittable: {
                    readonly type: "boolean";
                };
            };
            readonly additionalProperties: false;
        };
        readonly splitShift: {
            readonly type: "object";
            readonly required: readonly ["enabled", "maxBreakStartOffsetMinutes", "maxBreakTotalMinutes"];
            readonly properties: {
                readonly enabled: {
                    readonly type: "boolean";
                };
                readonly maxBreakStartOffsetMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly maxBreakTotalMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
            };
            readonly additionalProperties: false;
        };
        readonly mealBreak: {
            readonly type: "object";
            readonly required: readonly ["requiredIfShiftExceedsMinutes", "minMinutes", "maxMinutes", "maySplitIfShiftExceedsMinutes"];
            readonly properties: {
                readonly requiredIfShiftExceedsMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly minMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly maxMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly maySplitIfShiftExceedsMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
            };
            readonly additionalProperties: false;
        };
        readonly dailyRest: {
            readonly type: "object";
            readonly required: readonly ["minMinutes", "reducedMinMinutes", "reducedMaxCount", "split"];
            readonly properties: {
                readonly minMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly reducedMinMinutes: {
                    readonly type: "integer";
                    readonly minimum: 1;
                };
                readonly reducedMaxCount: {
                    readonly type: readonly ["integer", "null"];
                    readonly minimum: 0;
                };
                readonly split: {
                    readonly type: "object";
                    readonly required: readonly ["firstPartMinMinutes", "lastPartMinMinutes"];
                    readonly properties: {
                        readonly firstPartMinMinutes: {
                            readonly type: "integer";
                            readonly minimum: 1;
                        };
                        readonly lastPartMinMinutes: {
                            readonly type: "integer";
                            readonly minimum: 1;
                        };
                    };
                    readonly additionalProperties: false;
                };
            };
            readonly additionalProperties: false;
        };
        readonly operational: {
            readonly type: "object";
            readonly required: readonly ["drivingExtensionMaxMinutes", "allowInValidation"];
            readonly properties: {
                readonly drivingExtensionMaxMinutes: {
                    readonly type: "integer";
                    readonly minimum: 0;
                };
                readonly allowInValidation: {
                    readonly type: "boolean";
                };
            };
            readonly additionalProperties: false;
        };
    };
    readonly additionalProperties: false;
};
export declare const shiftJsonSchema: {
    readonly $schema: "https://json-schema.org/draft/2020-12/schema";
    readonly $id: "https://ufa.example/schemas/shift.schema.json";
    readonly title: "Shift";
    readonly type: "object";
    readonly required: readonly ["id", "segments"];
    readonly properties: {
        readonly id: {
            readonly type: "string";
            readonly minLength: 1;
        };
        readonly segments: {
            readonly type: "array";
            readonly minItems: 1;
            readonly items: {
                readonly type: "object";
                readonly required: readonly ["kind", "start", "end"];
                readonly properties: {
                    readonly kind: {
                        readonly enum: readonly ["driving", "break", "otherWork", "meal", "splitShiftBreak"];
                    };
                    readonly start: {
                        readonly type: "string";
                        readonly format: "date-time";
                    };
                    readonly end: {
                        readonly type: "string";
                        readonly format: "date-time";
                    };
                };
                readonly additionalProperties: false;
            };
        };
    };
    readonly additionalProperties: false;
};
export declare const driverDayJsonSchema: {
    readonly $schema: "https://json-schema.org/draft/2020-12/schema";
    readonly $id: "https://ufa.example/schemas/driver-day.schema.json";
    readonly title: "DriverDay";
    readonly type: "object";
    readonly required: readonly ["shift"];
    readonly properties: {
        readonly shift: {
            readonly $schema: "https://json-schema.org/draft/2020-12/schema";
            readonly $id: "https://ufa.example/schemas/shift.schema.json";
            readonly title: "Shift";
            readonly type: "object";
            readonly required: readonly ["id", "segments"];
            readonly properties: {
                readonly id: {
                    readonly type: "string";
                    readonly minLength: 1;
                };
                readonly segments: {
                    readonly type: "array";
                    readonly minItems: 1;
                    readonly items: {
                        readonly type: "object";
                        readonly required: readonly ["kind", "start", "end"];
                        readonly properties: {
                            readonly kind: {
                                readonly enum: readonly ["driving", "break", "otherWork", "meal", "splitShiftBreak"];
                            };
                            readonly start: {
                                readonly type: "string";
                                readonly format: "date-time";
                            };
                            readonly end: {
                                readonly type: "string";
                                readonly format: "date-time";
                            };
                        };
                        readonly additionalProperties: false;
                    };
                };
            };
            readonly additionalProperties: false;
        };
        readonly nextShiftStart: {
            readonly type: "string";
            readonly format: "date-time";
        };
        readonly context: {
            readonly type: "object";
            readonly properties: {
                readonly peakPeriods: {
                    readonly type: "array";
                    readonly items: {
                        readonly type: "object";
                        readonly required: readonly ["start", "end"];
                        readonly properties: {
                            readonly start: {
                                readonly type: "string";
                                readonly format: "date-time";
                            };
                            readonly end: {
                                readonly type: "string";
                                readonly format: "date-time";
                            };
                        };
                        readonly additionalProperties: false;
                    };
                };
            };
            readonly additionalProperties: false;
        };
        readonly dailyRestSplit: {
            readonly type: "object";
            readonly required: readonly ["firstPartMinutes", "lastPartMinutes"];
            readonly properties: {
                readonly firstPartMinutes: {
                    readonly type: "integer";
                    readonly minimum: 0;
                };
                readonly lastPartMinutes: {
                    readonly type: "integer";
                    readonly minimum: 0;
                };
            };
            readonly additionalProperties: false;
        };
    };
    readonly additionalProperties: false;
};
