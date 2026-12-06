// Training suggestions: rules, not AI. Instant, offline, and the same every time.
// Exercise matching works from names and the exercise's muscle and equipment,
// so custom exercises are covered as long as their names are plain.
import { z } from 'zod';
import { estimatedOneRepMax, type Exercise, type SetEntry } from './training.ts';
import { addDays } from './dates.ts';
import { daysBetween, weekStart } from './progress.ts';

// ---------------------------------------------------------------------------
// Your training setup

export const BODY_AREAS = ['shoulders', 'elbows', 'wrists', 'lower back', 'knees'] as const;
type BodyArea = (typeof BODY_AREAS)[number];
export const EQUIPMENT_KINDS = ['barbell', 'dumbbell', 'machine', 'cable', 'kettlebell', 'band'] as const;

export const trainingSetupSchema = z
  .object({
    /** what you have; empty means everything (a full gym). Bodyweight is always available. */
    equipment: z.array(z.enum(EQUIPMENT_KINDS)).default([]),
    /** areas to go easy on: swaps steer away from exercises that load them */
    protectedAreas: z.array(z.enum(BODY_AREAS)).default([]),
    /** exercises never offered as a swap or suggestion (still loggable) */
    neverSuggest: z.array(z.string().trim().min(1).max(60)).max(100).default([]),
    /** exercises whose tips you hid (pain notes still show) */
    hiddenTips: z.array(z.string().uuid()).max(500).default([]),
    /** strength goals: exercise id to an estimated one-rep max, in kg */
    goals: z.record(z.string().uuid(), z.number().positive().max(1000)).default({}),
    /** the weekdays you train, 0 = Sunday */
    /** exercises whose reps are counted per side (lunges, single-arm rows) */
    perSide: z.array(z.string().uuid()).max(500).default([]),
    trainingDays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    /** plate sizes your gym has, per unit; missing means a typical set */
    plates: z.object({ lb: z.array(z.number().positive().max(100)).max(12).optional(), kg: z.array(z.number().positive().max(50)).max(12).optional() }).default({}),
    /** your own bars and plate-loaded machines */
    bars: z
      .array(z.object({ id: z.string().min(1).max(40), name: z.string().trim().min(1).max(40), weight: z.number().min(0).max(500), unit: z.enum(['lb', 'kg']), sides: z.union([z.literal(1), z.literal(2)]) }))
      .max(20)
      .default([]),
    /** the bar last used for each exercise (exercise id to bar id) */
    barFor: z.record(z.string(), z.string().max(40)).default({}),
    /** days you planned ahead: a date to a routine id, or 'rest' (past dates are dropped when you plan again) */
    planned: z.record(z.string().regex(/^\d{4}-\d{2}-\d{2}$/), z.string().min(1).max(60)).default({}),
    /** a lighter week every so many weeks (0 = never offered), and the last one taken */
    deload: z
      .object({ every: z.number().int().min(0).max(12).default(6), from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null), until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null) })
      .default({ every: 6, from: null, until: null }),
  })
  .default({ equipment: [], protectedAreas: [], neverSuggest: [], hiddenTips: [], goals: {}, perSide: [], trainingDays: [], plates: {}, bars: [], barFor: {}, planned: {}, deload: { every: 6, from: null, until: null } });
export type TrainingSetup = z.infer<typeof trainingSetupSchema>;

// Name fragments for movements that put real load on each area.
const AREA_WORDS: Record<BodyArea, string[]> = {
  shoulders: ['overhead press', 'shoulder press', 'military press', 'push press', 'dip', 'upright row', 'behind the neck', 'snatch', 'handstand', 'bench press', 'incline'],
  elbows: ['skull crusher', 'close-grip', 'triceps extension', 'preacher', 'chin-up', 'dip'],
  wrists: ['front squat', 'push-up', 'skull crusher', 'barbell curl', 'clean', 'snatch', 'handstand'],
  'lower back': ['deadlift', 'barbell row', 'bent-over', 'good morning', 'back extension', 'romanian', 'back squat', 'clean', 'swing', 't-bar'],
  knees: ['squat', 'lunge', 'leg press', 'leg extension', 'step-up', 'jump', 'pistol'],
};

/** The protected areas an exercise loads, judged by its name. */
export function areasLoaded(name: string, areas: readonly BodyArea[] = BODY_AREAS): BodyArea[] {
  const n = name.toLowerCase();
  return areas.filter((a) => AREA_WORDS[a].some((w) => n.includes(w)));
}

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
/** Whether a name is on a never-suggest list (whole words, so "row" doesn't block "narrow grip"). */
export function onList(name: string, list: string[]): boolean {
  const have = ` ${words(name).join(' ')} `;
  return list.some((item) => {
    const w = words(item);
    return w.length > 0 && have.includes(` ${w.join(' ')} `);
  });
}

export const hasEquipment = (ex: Pick<Exercise, 'equipment'>, setup: TrainingSetup) =>
  !setup.equipment.length || ex.equipment === 'bodyweight' || (setup.equipment as string[]).includes(ex.equipment);

// ---------------------------------------------------------------------------
// Swaps

export interface Swap {
  exercise: Exercise;
  reasons: string[];
}

/**
 * Exercises that train the same muscle, best first, each with why it fits.
 * Leaves out what you can't do (equipment), shouldn't (protected areas) or
 * don't want (never-suggest).
 */
export function rankSwaps(target: Exercise, library: (Exercise & { uses?: number })[], setup: TrainingSetup, limit = 5): Swap[] {
  const strained = areasLoaded(target.name, setup.protectedAreas);
  const out: (Swap & { score: number })[] = [];
  for (const ex of library) {
    if (ex.id === target.id || ex.muscle !== target.muscle) continue;
    if (!hasEquipment(ex, setup) || onList(ex.name, setup.neverSuggest)) continue;
    if (areasLoaded(ex.name, setup.protectedAreas).length) continue;
    const reasons = [`works your ${ex.muscle}`];
    let score = 0;
    const eased = strained.filter((a) => !areasLoaded(ex.name, [a]).length);
    if (eased.length) {
      reasons.push(`easier on your ${eased.join(' and ')}`);
      score += 4;
    }
    if ((ex.uses ?? 0) > 0) {
      reasons.push('you’ve done it before');
      score += 3;
    }
    if (ex.kind === target.kind) score += 2;
    // The everyday list first; the big library fills in when there's nothing closer.
    if (ex.library && !(ex.uses ?? 0)) score -= 3;
    if (ex.howTo) score += 1;
    if (ex.equipment !== target.equipment) {
      reasons.push(ex.equipment === 'bodyweight' ? 'no equipment needed' : `uses a ${ex.equipment}`);
      score += 1;
    }
    out.push({ exercise: ex, reasons, score });
  }
  return out
    .sort((a, b) => b.score - a.score || a.exercise.name.localeCompare(b.exercise.name))
    .slice(0, limit)
    .map(({ exercise, reasons }) => ({ exercise, reasons }));
}

// ---------------------------------------------------------------------------
// Stalled lifts

/** The best effort in a session: estimated one-rep max, or most reps for bodyweight work. */
function sessionBest(sets: SetEntry[]): number | null {
  let best: number | null = null;
  for (const s of sets) {
    if (!s.done || s.warmup || !s.reps) continue;
    const v = s.weightKg ? estimatedOneRepMax(s.weightKg, s.reps) : s.reps;
    if (v !== null && (best === null || v > best)) best = v;
  }
  return best;
}

/**
 * True when the last three sessions (spread over at least two weeks) did no
 * better than the sessions before them. Sessions are newest first.
 */
export function isStalled(sessions: { date: string; sets: SetEntry[] }[]): boolean {
  const bests = sessions.map((s) => ({ date: s.date, best: sessionBest(s.sets) })).filter((s): s is { date: string; best: number } => s.best !== null);
  if (bests.length < 5) return false;
  if (daysBetween(bests[3]!.date, bests[0]!.date) < 14) return false;
  const recent = Math.max(...bests.slice(0, 3).map((b) => b.best));
  const before = Math.max(...bests.slice(3, 8).map((b) => b.best));
  return recent <= before * 1.01;
}

// ---------------------------------------------------------------------------
// This week's gaps

export const MAJOR_GROUPS: Record<string, string[]> = {
  chest: ['chest'],
  back: ['back'],
  shoulders: ['shoulders'],
  legs: ['quads', 'hamstrings', 'glutes'],
};

/**
 * Major muscle groups with no working sets this week (Monday to Sunday). Quiet
 * early in the week: it only speaks from Thursday, or once you've trained twice.
 */
export function weeklyGaps(setsByMuscle: Record<string, number>, workoutsThisWeek: number, today: string): string[] {
  const dayOfWeek = daysBetween(weekStart(today), today); // 0 = Monday
  if (dayOfWeek < 3 && workoutsThisWeek < 2) return [];
  if (workoutsThisWeek === 0) return [];
  const full = (setsByMuscle['full body'] ?? 0) > 0;
  return Object.entries(MAJOR_GROUPS)
    .filter(([, muscles]) => !full && muscles.every((m) => !setsByMuscle[m]))
    .map(([group]) => group);
}

// ---------------------------------------------------------------------------
// Strength goals

type GoalProjection =
  | { status: 'reached'; currentKg: number }
  | { status: 'projected'; currentKg: number; perWeekKg: number; date: string; capped: boolean }
  | { status: 'flat'; currentKg: number }
  | { status: 'not-enough'; currentKg: number | null };

/** Fastest pace a projection will assume: 1.5% of your current strength a week. */
const MAX_WEEKLY_GAIN = 0.015;

/**
 * When you'd reach a target one-rep max at your recent pace: a straight-line
 * trend through the last eight weeks of sessions, never faster than 1.5% a week.
 * An estimate to aim at, not a promise. Sessions are newest first.
 */
export function projectGoal(sessions: { date: string; sets: SetEntry[] }[], targetKg: number, today: string): GoalProjection {
  const pts = sessions
    .filter((s) => daysBetween(s.date, today) <= 56)
    .map((s) => ({ x: daysBetween(today, s.date), y: sessionBestKg(s.sets) }))
    .filter((p): p is { x: number; y: number } => p.y !== null);
  const latest = sessions.map((s) => sessionBestKg(s.sets)).find((v) => v !== null) ?? null;
  if (latest !== null && latest >= targetKg) return { status: 'reached', currentKg: latest };
  if (pts.length < 3 || Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x)) < 14) return { status: 'not-enough', currentKg: latest };
  const n = pts.length;
  const mx = pts.reduce((t, p) => t + p.x, 0) / n;
  const my = pts.reduce((t, p) => t + p.y, 0) / n;
  const slope = pts.reduce((t, p) => t + (p.x - mx) * (p.y - my), 0) / pts.reduce((t, p) => t + (p.x - mx) ** 2, 0);
  const current = Math.max(my + slope * (0 - mx), latest ?? 0);
  if (current >= targetKg) return { status: 'reached', currentKg: current };
  let perWeek = slope * 7;
  if (perWeek < current * 0.001) return { status: 'flat', currentKg: current };
  const capped = perWeek > current * MAX_WEEKLY_GAIN;
  if (capped) perWeek = current * MAX_WEEKLY_GAIN;
  const weeks = (targetKg - current) / perWeek;
  if (weeks > 104) return { status: 'flat', currentKg: current };
  return { status: 'projected', currentKg: current, perWeekKg: perWeek, date: addDays(today, Math.ceil(weeks * 7)), capped };
}

const sessionBestKg = (sets: SetEntry[]) => {
  let best: number | null = null;
  for (const s of sets) {
    if (!s.done || s.warmup || !s.reps || !s.weightKg) continue;
    const v = estimatedOneRepMax(s.weightKg, s.reps);
    if (v !== null && (best === null || v > best)) best = v;
  }
  return best;
};

// ---------------------------------------------------------------------------
// A bit of fun for the finish screen

const THINGS: [one: string, many: string, kg: number][] = [
  ['car', 'cars', 1400],
  ['grand piano', 'grand pianos', 480],
  ['motorcycle', 'motorcycles', 200],
  ['fridge', 'fridges', 90],
  ['golden retriever', 'golden retrievers', 32],
  ['bowling ball', 'bowling balls', 7],
];

/** "That's about 6 grand pianos." Picks the biggest thing you lifted at least two of. */
export function volumeComparison(volumeKg: number): string | null {
  for (const [one, many, kg] of THINGS) {
    if (volumeKg / kg < 2) continue;
    const n = Math.round(volumeKg / kg);
    return `That’s about ${n} ${n === 1 ? one : many} lifted today.`;
  }
  return null;
}

// Deload weeks ------------------------------------------------------------------------

/** A deload week: half the sets (at least one) at about 90% of the weight. */
export const DELOAD_SETS = 0.5;
export const DELOAD_WEIGHT = 0.9;

/** The deload's version of a planned exercise, rounded to the weight step you load in. */
export function deloaded(sets: number, weightKg: number | null, stepKg: number) {
  return { sets: Math.max(1, Math.ceil(sets * DELOAD_SETS)), weightKg: weightKg === null ? null : Math.round((weightKg * DELOAD_WEIGHT) / stepKg) * stepKg };
}

/**
 * Weeks in a row before this one with at least one workout, counting back no
 * further than the last deload. Monday weeks.
 */
export function weeksTrainedInARow(workoutDates: string[], today: string, lastDeloadUntil: string | null): number {
  const weeks = new Set(workoutDates.filter((d) => !lastDeloadUntil || d > lastDeloadUntil).map(weekStart));
  let n = 0;
  for (let w = addDays(weekStart(today), -7); weeks.has(w); w = addDays(w, -7)) n++;
  return n;
}

/**
 * Where this week sits in a training block (a mesocycle): the weeks between
 * deloads, getting harder as it goes. Reps in reserve on your top sets run from
 * 3 in the first week down to 0 in the last before the deload. Null when deloads
 * are off or one is due.
 */
export function blockWeek(weeksInARow: number, every: number): { week: number; of: number; rir: number } | null {
  if (every < 2 || weeksInARow >= every) return null;
  const week = weeksInARow + 1;
  return { week, of: every, rir: Math.max(0, 3 - Math.floor(((week - 1) * 4) / (every - 1))) };
}

// Generated workouts ------------------------------------------------------------------

/** Muscles a generated workout picks from, big ones first when equally rested. */
const PICKABLE = ['chest', 'back', 'quads', 'shoulders', 'hamstrings', 'glutes', 'biceps', 'triceps', 'core'] as const;

export interface GeneratedItem {
  exercise: Exercise;
  sets: number;
  repMin: number;
  repMax: number;
}

/**
 * A workout for the muscles that have rested longest: two exercises each for the
 * two most rested, one for the third. Exercises you've done come first, then the
 * everyday list; your equipment, protected areas and never-suggest list apply.
 * Nothing trained in the last 2 days is picked when anything else is free.
 */
export function generateWorkout(library: (Exercise & { uses?: number })[], setup: TrainingSetup, lastTrained: Record<string, string>, today: string): { name: string; items: GeneratedItem[] } {
  const rested = (m: string) => (lastTrained[m] ? daysBetween(lastTrained[m]!, today) : 999);
  const muscles = [...PICKABLE].sort((a, b) => Math.min(rested(b), 14) - Math.min(rested(a), 14) || PICKABLE.indexOf(a) - PICKABLE.indexOf(b));
  const fresh = muscles.filter((m) => rested(m) > 2);
  const order = fresh.length >= 3 ? fresh : muscles;
  const usable = library.filter(
    (ex) => (ex.kind === 'weight' || ex.kind === 'bodyweight') && hasEquipment(ex, setup) && !onList(ex.name, setup.neverSuggest) && !areasLoaded(ex.name, setup.protectedAreas).length,
  );
  const score = (ex: Exercise & { uses?: number }) => Math.min(ex.uses ?? 0, 20) * 3 + (ex.library ? 0 : 4) + (ex.howTo ? 1 : 0);
  const items: GeneratedItem[] = [];
  const picked: string[] = [];
  // A muscle with nothing you can do here is skipped, and the next most rested one takes its place.
  for (const muscle of order) {
    if (picked.length === 3) break;
    const choices = usable.filter((ex) => ex.muscle === muscle).sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name));
    if (!choices.length) continue;
    for (const ex of choices.slice(0, picked.length < 2 ? 2 : 1)) items.push({ exercise: ex, sets: 3, repMin: muscle === 'core' ? 10 : 8, repMax: muscle === 'core' ? 15 : 12 });
    picked.push(muscle);
  }
  const name = picked.length ? `${picked.map((m, i) => (i ? m : m[0]!.toUpperCase() + m.slice(1))).join(', ').replace(/, ([^,]*)$/, ' and $1')}` : 'Workout';
  return { name, items };
}
