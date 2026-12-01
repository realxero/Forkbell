// A first weight for a lift you've never logged. Sets the bar low on purpose:
// the first session is for finding your real number, not testing it.
//
// Where it comes from, best first:
//  1. A related lift you have logged (bench press → dumbbell press), through
//     typical ratios between lifts (Strength Level and Symmetric Strength data).
//  2. Your bodyweight and the "beginner" strength standard for the movement.
// Either way it aims for about 3 reps in reserve at the top of the rep range
// (Epley), then takes 10% off a bodyweight guess.
import { estimatedOneRepMax, weightForReps, type SetEntry } from './training.ts';

type Family = 'bench' | 'press' | 'squat' | 'hinge' | 'row';

/** Beginner one-rep max as a share of bodyweight, men and women. */
const BEGINNER: Record<Family, [male: number, female: number]> = {
  bench: [0.5, 0.25],
  press: [0.35, 0.2],
  squat: [0.75, 0.5],
  hinge: [1.0, 0.6],
  row: [0.4, 0.25],
};

/** Each lift as a share of its family's main lift. perHand: a dumbbell in each hand (or one dumbbell). */
const LIFTS: Record<string, { family: Family; ratio: number; perHand?: boolean }> = {
  'bench press': { family: 'bench', ratio: 1 },
  'incline bench press': { family: 'bench', ratio: 0.8 },
  'dumbbell bench press': { family: 'bench', ratio: 0.37, perHand: true },
  'incline dumbbell press': { family: 'bench', ratio: 0.32, perHand: true },
  'machine chest press': { family: 'bench', ratio: 0.9 },
  'dumbbell fly': { family: 'bench', ratio: 0.12, perHand: true },
  'cable fly': { family: 'bench', ratio: 0.12 },
  'close-grip bench press': { family: 'bench', ratio: 0.85 },
  'skull crusher': { family: 'bench', ratio: 0.3 },
  'triceps pushdown': { family: 'bench', ratio: 0.3 },
  'overhead triceps extension': { family: 'bench', ratio: 0.25 },
  'overhead press': { family: 'press', ratio: 1 },
  'dumbbell shoulder press': { family: 'press', ratio: 0.37, perHand: true },
  'machine shoulder press': { family: 'press', ratio: 0.9 },
  'lateral raise': { family: 'press', ratio: 0.13, perHand: true },
  'cable lateral raise': { family: 'press', ratio: 0.08 },
  'rear delt fly': { family: 'press', ratio: 0.12, perHand: true },
  'back squat': { family: 'squat', ratio: 1 },
  'front squat': { family: 'squat', ratio: 0.8 },
  'goblet squat': { family: 'squat', ratio: 0.3, perHand: true },
  'hack squat': { family: 'squat', ratio: 0.9 },
  'leg press': { family: 'squat', ratio: 1.5 },
  'bulgarian split squat': { family: 'squat', ratio: 0.2, perHand: true },
  'walking lunge': { family: 'squat', ratio: 0.2, perHand: true },
  'leg extension': { family: 'squat', ratio: 0.4 },
  'standing calf raise': { family: 'squat', ratio: 0.8 },
  'seated calf raise': { family: 'squat', ratio: 0.5 },
  deadlift: { family: 'hinge', ratio: 1 },
  'romanian deadlift': { family: 'hinge', ratio: 0.65 },
  'dumbbell romanian deadlift': { family: 'hinge', ratio: 0.25, perHand: true },
  'hip thrust': { family: 'hinge', ratio: 0.9 },
  'lying leg curl': { family: 'hinge', ratio: 0.25 },
  'seated leg curl': { family: 'hinge', ratio: 0.3 },
  'power clean': { family: 'hinge', ratio: 0.5 },
  'kettlebell swing': { family: 'hinge', ratio: 0.15, perHand: true },
  'barbell row': { family: 'row', ratio: 1 },
  'lat pulldown': { family: 'row', ratio: 1 },
  'seated cable row': { family: 'row', ratio: 1 },
  'chest-supported row': { family: 'row', ratio: 0.9 },
  'one-arm dumbbell row': { family: 'row', ratio: 0.45, perHand: true },
  'face pull': { family: 'row', ratio: 0.35 },
  'barbell curl': { family: 'row', ratio: 0.55 },
  'dumbbell curl': { family: 'row', ratio: 0.22, perHand: true },
  'hammer curl': { family: 'row', ratio: 0.25, perHand: true },
  'cable curl': { family: 'row', ratio: 0.5 },
  'preacher curl': { family: 'row', ratio: 0.45 },
  'cable crunch': { family: 'row', ratio: 0.6 },
};

const key = (name: string) => name.trim().toLowerCase();

/** Whether there's a starting guess for this lift at all. */
export const hasStartingRatio = (name: string) => key(name) in LIFTS;

/** Your best estimated one-rep max from these sets (working sets of 10 reps or fewer). */
export function bestE1rm(sets: SetEntry[]): number | null {
  let best: number | null = null;
  for (const s of sets) {
    if (!s.done || s.warmup || s.drop || !s.weightKg || !s.reps) continue;
    const e = estimatedOneRepMax(s.weightKg, s.reps);
    if (e && (best === null || e > best)) best = e;
  }
  return best;
}

export interface StartingWeight {
  weightKg: number;
  /** what it's based on, in plain words */
  basis: string;
  note: string;
}

/**
 * A cautious first weight for `name`, or null when there's nothing to go on.
 * known: your best estimated one-rep max for lifts you have logged, by name.
 */
export function startingWeight(o: {
  name: string;
  repMax: number;
  stepKg: number;
  known: Record<string, number>;
  bodyweightKg: number | null;
  sex: 'male' | 'female' | null;
}): StartingWeight | null {
  const lift = LIFTS[key(o.name)];
  if (!lift) return null;
  // A related lift you've done says more about you than any table.
  let family1rm: number | null = null;
  let from: string | null = null;
  for (const [name, e1rm] of Object.entries(o.known)) {
    const other = LIFTS[key(name)];
    if (!other || other.family !== lift.family || key(name) === key(o.name)) continue;
    const guess = e1rm / other.ratio;
    // Prefer the lift closest to the family's main lift (big ratios carry over best).
    if (family1rm === null || other.ratio > (LIFTS[key(from!)]?.ratio ?? 0)) {
      family1rm = guess;
      from = name;
    }
  }
  let safety = 1;
  let basis: string;
  if (family1rm !== null && from) {
    basis = `your ${from.toLowerCase()}`;
  } else if (o.bodyweightKg) {
    const [m, f] = BEGINNER[lift.family];
    family1rm = o.bodyweightKg * (o.sex === 'male' ? m : o.sex === 'female' ? f : (m + f) / 2);
    safety = 0.9;
    basis = 'your bodyweight';
  } else return null;
  // About 3 reps in reserve at the top of the range.
  const raw = weightForReps(family1rm * lift.ratio, o.repMax + 3) * safety;
  const step = o.stepKg > 0 ? o.stepKg : 1;
  const weightKg = Math.max(step, Math.floor(raw / step) * step);
  return {
    weightKg: Math.round(weightKg * 100) / 100,
    basis,
    note: `A starting guess from ${basis}${lift.perHand ? ', per dumbbell' : ''}. If the first set leaves more than 3 reps in the tank, add a step; if you can't reach the bottom of the range, drop one.`,
  };
}
