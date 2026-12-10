#!/usr/bin/env node
// validate --rules rules.json --shift shift.json
//
// Prints the validation result as JSON. Exit 1 when the shift has an error, exit 2 when an
// input cannot be read or the rules are invalid.

import { readFileSync } from 'node:fs';
import { assertValidRules, defaultCitySuburbanRules } from './rules.ts';
import { validateShift } from './validate.ts';
import type { DriverDay, Shift, ShiftRules } from './types.ts';

interface Args {
  rules?: string;
  shift?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--rules') {
      const value = argv[++i];
      if (value !== undefined) args.rules = value;
    } else if (token === '--shift') {
      const value = argv[++i];
      if (value !== undefined) args.shift = value;
    }
    else if (token === '--help' || token === '-h') {
      console.log('Usage: validate --rules <rules.json> --shift <shift.json>');
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${token}`);
    }
  }
  if (!args.shift) throw new Error('--shift is required');
  return args;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8')) as unknown;
}

function main(): number {
  let args: Args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }

  let rules: ShiftRules = defaultCitySuburbanRules;
  try {
    if (args.rules) rules = readJson(args.rules) as ShiftRules;
    assertValidRules(rules);
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }

  let day: DriverDay;
  try {
    const raw = readJson(args.shift!) as unknown;
    const object = raw as Record<string, unknown>;
    day = object && typeof object === 'object' && 'shift' in object
      ? (raw as DriverDay)
      : { shift: raw as Shift };
  } catch (error) {
    console.error((error as Error).message);
    return 2;
  }

  const result = validateShift(day, rules);
  console.log(JSON.stringify(result, null, 2));
  return result.valid ? 0 : 1;
}

process.exit(main());
