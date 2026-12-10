// JSON Schema for the two external inputs. No dependencies: these are plain objects, so a
// caller can write them to files or feed them to any JSON Schema validator.
export const shiftRulesJsonSchema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://ufa.example/schemas/shift-rules.schema.json',
    title: 'ShiftRules',
    type: 'object',
    required: [
        'id', 'version', 'maxShiftMinutes', 'maxDrivingMinutes',
        'maxDrivingMinutesWhenSplitShift', 'drivingBreak', 'splitShift', 'mealBreak',
        'dailyRest', 'operational',
    ],
    properties: {
        id: { type: 'string', minLength: 1 },
        version: { type: 'string', minLength: 1 },
        maxShiftMinutes: { type: 'integer', minimum: 1 },
        maxDrivingMinutes: { type: 'integer', minimum: 1 },
        maxDrivingMinutesWhenSplitShift: { type: 'integer', minimum: 1 },
        drivingBreak: {
            type: 'object',
            required: ['triggerAfterDrivingMinutes', 'totalMinutes', 'minPartMinutes', 'splittable'],
            properties: {
                triggerAfterDrivingMinutes: { type: 'integer', minimum: 1 },
                totalMinutes: { type: 'integer', minimum: 1 },
                minPartMinutes: { type: 'integer', minimum: 1 },
                splittable: { type: 'boolean' },
            },
            additionalProperties: false,
        },
        splitShift: {
            type: 'object',
            required: ['enabled', 'maxBreakStartOffsetMinutes', 'maxBreakTotalMinutes'],
            properties: {
                enabled: { type: 'boolean' },
                maxBreakStartOffsetMinutes: { type: 'integer', minimum: 1 },
                maxBreakTotalMinutes: { type: 'integer', minimum: 1 },
            },
            additionalProperties: false,
        },
        mealBreak: {
            type: 'object',
            required: ['requiredIfShiftExceedsMinutes', 'minMinutes', 'maxMinutes', 'maySplitIfShiftExceedsMinutes'],
            properties: {
                requiredIfShiftExceedsMinutes: { type: 'integer', minimum: 1 },
                minMinutes: { type: 'integer', minimum: 1 },
                maxMinutes: { type: 'integer', minimum: 1 },
                maySplitIfShiftExceedsMinutes: { type: 'integer', minimum: 1 },
            },
            additionalProperties: false,
        },
        dailyRest: {
            type: 'object',
            required: ['minMinutes', 'reducedMinMinutes', 'reducedMaxCount', 'split'],
            properties: {
                minMinutes: { type: 'integer', minimum: 1 },
                reducedMinMinutes: { type: 'integer', minimum: 1 },
                reducedMaxCount: { type: ['integer', 'null'], minimum: 0 },
                split: {
                    type: 'object',
                    required: ['firstPartMinMinutes', 'lastPartMinMinutes'],
                    properties: {
                        firstPartMinMinutes: { type: 'integer', minimum: 1 },
                        lastPartMinMinutes: { type: 'integer', minimum: 1 },
                    },
                    additionalProperties: false,
                },
            },
            additionalProperties: false,
        },
        operational: {
            type: 'object',
            required: ['drivingExtensionMaxMinutes', 'allowInValidation'],
            properties: {
                drivingExtensionMaxMinutes: { type: 'integer', minimum: 0 },
                allowInValidation: { type: 'boolean' },
            },
            additionalProperties: false,
        },
    },
    additionalProperties: false,
};
export const shiftJsonSchema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://ufa.example/schemas/shift.schema.json',
    title: 'Shift',
    type: 'object',
    required: ['id', 'segments'],
    properties: {
        id: { type: 'string', minLength: 1 },
        segments: {
            type: 'array',
            minItems: 1,
            items: {
                type: 'object',
                required: ['kind', 'start', 'end'],
                properties: {
                    kind: { enum: ['driving', 'break', 'otherWork', 'meal', 'splitShiftBreak'] },
                    start: { type: 'string', format: 'date-time' },
                    end: { type: 'string', format: 'date-time' },
                },
                additionalProperties: false,
            },
        },
    },
    additionalProperties: false,
};
export const driverDayJsonSchema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: 'https://ufa.example/schemas/driver-day.schema.json',
    title: 'DriverDay',
    type: 'object',
    required: ['shift'],
    properties: {
        shift: shiftJsonSchema,
        nextShiftStart: { type: 'string', format: 'date-time' },
        context: {
            type: 'object',
            properties: {
                peakPeriods: {
                    type: 'array',
                    items: {
                        type: 'object',
                        required: ['start', 'end'],
                        properties: {
                            start: { type: 'string', format: 'date-time' },
                            end: { type: 'string', format: 'date-time' },
                        },
                        additionalProperties: false,
                    },
                },
            },
            additionalProperties: false,
        },
        dailyRestSplit: {
            type: 'object',
            required: ['firstPartMinutes', 'lastPartMinutes'],
            properties: {
                firstPartMinutes: { type: 'integer', minimum: 0 },
                lastPartMinutes: { type: 'integer', minimum: 0 },
            },
            additionalProperties: false,
        },
    },
    additionalProperties: false,
};
