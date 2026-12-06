// Changes that work offline: each updates the copy on the device first, so the
// screen shows it straight away, then sends it (now or when back online).
import {
  barcodeVariants,
  setVolumeKg,
  sumEntries,
  weightTrend,
  type DiaryDay,
  type WorkoutProposal,
  type DiaryEntry,
  type Food,
  type FoodCandidate,
  type Me,
  type Meal,
  type Program,
  type RecentFoods,
  type Workout,
  type WorkoutSummary,
  type SavedMeal,
  type WaterDay,
  waterTotal,
  type Fast,
  type Fasts,
  fastProgress,
  fastStreak,
  todayLocal,
  deviceTimeZone,
  instant,
  toIso,
} from '@forkbell/shared';
import { cachedGet, cachedPaths, newId, readCache, send, updateCache, writeCache } from './sync';
import { patch, post } from './api';
import { haptic } from './haptics';

const emptyDay = (date: string): DiaryDay => {
  const me = readCache<Me>('/api/me');
  return {
    date,
    entries: [],
    totals: sumEntries([]),
    goals: me?.goals ?? { kcal: null, protein: null, carbs: null, fat: null },
  };
};
const withEntries = (day: DiaryDay, entries: DiaryEntry[]): DiaryDay => ({ ...day, entries, totals: sumEntries(entries) });

// Food ----------------------------------------------------------------------

/** Log a food. Works offline; a database search hit is saved to your foods by the server when it arrives. */
/** amount and unit: how it was said (1 serving, 4 oz); grams is what the numbers use. */
export async function addEntry(input: { date: string; meal: Meal; grams: number; food: Food | FoodCandidate; amount?: number | null; unit?: string | null; name?: string | null; /** planned, not eaten yet */ planned?: boolean }) {
  const id = newId();
  const food: Food = 'id' in input.food ? input.food : { ...input.food, id: `pending-${id}` };
  updateCache<DiaryDay>(`/api/diary/${input.date}`, (day) => {
    const d = day ?? emptyDay(input.date);
    const entry: DiaryEntry = { id, date: input.date, meal: input.meal, grams: input.grams, food, amount: input.amount ?? null, unit: input.unit ?? null, name: input.name ?? null };
    // Planned food sits apart, so it never counts toward the day's totals.
    if (input.planned) return { ...d, planned: [...(d.planned ?? []), { ...entry, planned: true }] };
    return withEntries(d, [...d.entries, entry]);
  });
  if ('id' in input.food && !input.planned) {
    updateCache<RecentFoods>('/api/foods/recent', (r) => {
      if (!r) return r;
      const entry = { food, lastGrams: input.grams, lastAmount: input.amount ?? null, lastUnit: input.unit ?? null, lastMeal: input.meal, uses: (r.recent.find((x) => x.food.id === food.id)?.uses ?? 0) + 1 };
      return { ...r, recent: [entry, ...r.recent.filter((x) => x.food.id !== food.id)].slice(0, 15) };
    });
  }
  const said = { ...(input.amount && input.unit ? { amount: input.amount, unit: input.unit } : {}), ...(input.name ? { name: input.name } : {}), ...(input.planned ? { planned: true } : {}) };
  const body = 'id' in input.food ? { id, date: input.date, meal: input.meal, grams: input.grams, foodId: input.food.id, ...said } : { id, date: input.date, meal: input.meal, grams: input.grams, food: input.food, ...said };
  const r = await send<{ entry: DiaryEntry }>('POST', '/api/diary', body, { label: `${input.planned ? 'Plan' : 'Log'} ${food.name}` });
  if (!r.queued && r.data?.entry) {
    // Swap in the server's copy (a saved database food now has its real id).
    const real = r.data.entry;
    updateCache<DiaryDay>(`/api/diary/${input.date}`, (day) => day && { ...withEntries(day, day.entries.map((e) => (e.id === id ? real : e))), planned: day.planned?.map((e) => (e.id === id ? real : e)) });
  }
  if (input.planned) return r;
  nudgeReminders();
  haptic.success();
  return r;
}

/** A meal just got logged (or removed): replan this phone's reminders. */
const nudgeReminders = () => void import('./reminders').then((m) => m.refreshReminders()).catch(() => {});

export async function updateEntry(entry: DiaryEntry, patch: { grams?: number; meal?: Meal; amount?: number | null; unit?: string | null; name?: string | null; loggedAt?: string }) {
  const shown = { ...patch, ...(patch.name === '' ? { name: null } : {}) };
  updateCache<DiaryDay>(`/api/diary/${entry.date}`, (day) => day && { ...withEntries(day, day.entries.map((e) => (e.id === entry.id ? { ...e, ...shown } : e))), planned: day.planned?.map((e) => (e.id === entry.id ? { ...e, ...shown } : e)) });
  return send('PATCH', `/api/diary/${entry.id}`, patch, { label: `Change ${entry.name || entry.food.name}`, coalesceKey: `entry:${entry.id}` });
}

export async function deleteEntry(entry: DiaryEntry) {
  updateCache<DiaryDay>(`/api/diary/${entry.date}`, (day) => day && { ...withEntries(day, day.entries.filter((e) => e.id !== entry.id)), planned: day.planned?.filter((e) => e.id !== entry.id) });
  nudgeReminders();
  return send('DELETE', `/api/diary/${entry.id}`, undefined, { label: `Remove ${entry.food.name}` });
}

/** You ate something you planned: it moves into the day and starts counting. */
export async function eatEntry(entry: DiaryEntry) {
  // The time of the tap, so a queued change made offline keeps it.
  const at = new Date().toISOString();
  updateCache<DiaryDay>(`/api/diary/${entry.date}`, (day) =>
    day && { ...withEntries(day, [...day.entries, { ...entry, planned: false, loggedAt: at }]), planned: day.planned?.filter((e) => e.id !== entry.id) },
  );
  nudgeReminders();
  haptic.success();
  // Its own key, so a pending edit to the same entry isn't replaced by this.
  return send('PATCH', `/api/diary/${entry.id}`, { planned: false, loggedAt: at }, { label: `Ate ${entry.name || entry.food.name}`, coalesceKey: `eat:${entry.id}` });
}

/** Remove an entry by its id (Bell's corrections), even if this phone hasn't loaded that day. */
export async function removeEntryById(id: string, date: string) {
  const entry = findCachedEntry(id);
  if (entry) return deleteEntry(entry);
  updateCache<DiaryDay>(`/api/diary/${date}`, (day) => day && withEntries(day, day.entries.filter((e) => e.id !== id)));
  return send('DELETE', `/api/diary/${id}`, undefined, { label: 'Remove the old entry' });
}

/** An entry from any day on the device, for opening it offline. */
export function findCachedEntry(id: string): DiaryEntry | null {
  for (const path of cachedPaths('/api/diary/')) {
    const e = [...(readCache<DiaryDay>(path)?.entries ?? []), ...(readCache<DiaryDay>(path)?.planned ?? [])].find((x) => x.id === id);
    if (e) return e;
  }
  return null;
}

/** Copy a meal (or the whole day) from one day to another, entry by entry, so it works offline too. */
export async function copyDay(from: string, to: string, meal?: Meal) {
  const day = await cachedGet<DiaryDay>(`/api/diary/${from}`);
  const items = day.entries.filter((e) => !meal || e.meal === meal);
  for (const e of items) await addEntry({ date: to, meal: e.meal, grams: e.grams, food: e.food });
  return items.length;
}

/** Your foods and the common foods, kept on the device for searching offline. */
export async function foodLibrary(): Promise<Food[]> {
  try {
    return (await cachedGet<{ foods: Food[] }>('/api/foods/library')).foods;
  } catch {
    return [];
  }
}

export async function searchOffline(q: string): Promise<Food[]> {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const all = await foodLibrary();
  return all.filter((f) => words.every((w) => `${f.name} ${f.brand ?? ''}`.toLowerCase().includes(w))).slice(0, 30);
}

export async function findByBarcodeOffline(code: string): Promise<Food | null> {
  const codes = barcodeVariants(code);
  return (await foodLibrary()).find((f) => f.barcode && codes.includes(f.barcode)) ?? null;
}

/** Create your own food; offline it gets its id on the device and is sent later. */
export async function createFood(input: Omit<FoodCandidate, 'barcode' | 'portions' | 'sourceId' | 'servingLabel'> & { barcode: string | null; servingLabel?: string | null }): Promise<Food> {
  const id = newId();
  const body = { ...input, id };
  const r = await send<{ food: Food }>('POST', '/api/foods', body, { label: `Create ${input.name}` });
  const food: Food = !r.queued && r.data?.food ? r.data.food : { ...input, id, sourceId: null, servingLabel: input.servingLabel ?? null, portions: [] };
  updateCache<{ foods: Food[] }>('/api/foods/library', (lib) => lib && { foods: [food, ...lib.foods] });
  return food;
}

// Training ----------------------------------------------------------------------

/** The workout opened but not started yet: its clock waits until you're ready. One key, holding its id. */
const WAITING = 'device:workout-waiting';
export const isWaiting = (workoutId: string) => readCache<string>(WAITING) === workoutId;
export const stopWaiting = () => updateCache(WAITING, () => undefined);

/**
 * Start a workout. Online, the server fills in this session's suggested
 * weights. Offline, it starts from the routine on the device with empty sets.
 */
export async function startWorkout(date: string, routineId?: string, generate = false, plan?: WorkoutProposal): Promise<Workout> {
  const id = newId();
  const startedAt = new Date().toISOString();
  // The clock waits for Start workout on the workout screen (or the first ticked set).
  writeCache(WAITING, id);
  const r = await send<{ workout: Workout }>('POST', '/api/workouts', { id, date, startedAt, ...(routineId ? { routineId } : {}), ...(generate ? { generate } : {}), ...(plan ? { plan: { name: plan.name, items: plan.items.map((x) => ({ exerciseId: x.exercise.id, sets: x.sets, repMin: x.repMin, repMax: x.repMax })) } } : {}) }, { label: 'Start workout' });
  let workout: Workout;
  if (!r.queued && r.data?.workout) workout = r.data.workout;
  else {
    const routine = plan
      ? { name: plan.name, exercises: plan.items.map((x) => ({ exercise: x.exercise, restSeconds: x.exercise.restSeconds, sets: x.sets, repMin: x.repMin, repMax: x.repMax, superset: null })) }
      : readCache<{ programs: Program[] }>('/api/programs')?.programs.flatMap((p) => p.routines).find((x) => x.id === routineId);
    workout = {
      id,
      date,
      name: routine?.name ?? 'Workout',
      routineId: routineId ?? null,
      startedAt,
      finishedAt: null,
      notes: null,
      exercises: (routine?.exercises ?? []).map((x) => ({
        exercise: x.exercise,
        restSeconds: x.restSeconds,
        targetSets: x.sets,
        repMin: x.repMin,
        repMax: x.repMax,
        sets: Array.from({ length: x.sets }, () => ({ weightKg: null, reps: null, seconds: null, rpe: null, warmup: false, done: false })),
        previous: [],
        superset: x.superset ?? null,
      })),
    };
    await saveWorkout(workout);
  }
  writeCache(`/api/workouts/${workout.id}`, { workout });
  writeCache('/api/workouts/open', { workout });
  return workout;
}

export async function saveWorkout(w: Workout) {
  writeCache(`/api/workouts/${w.id}`, { workout: w });
  if (!w.finishedAt) writeCache('/api/workouts/open', { workout: w });
  return send(
    'PUT',
    `/api/workouts/${w.id}`,
    {
      name: w.name,
      date: w.date,
      notes: w.notes,
      // A finished workout can have its times fixed; one that's going sends its start, which moves when you tap Start workout.
      ...(w.finishedAt ? { startedAt: toIso(w.startedAt), finishedAt: toIso(w.finishedAt) } : { startedAt: toIso(w.startedAt) }),
      exercises: w.exercises.map((e) => ({ exerciseId: e.exercise.id, restSeconds: e.restSeconds, targetSets: e.targetSets, repMin: e.repMin, repMax: e.repMax, sets: e.sets, pain: e.pain ?? false, painNote: e.painNote ?? null, superset: e.superset ?? null })),
    },
    { label: `Save ${w.name}`, coalesceKey: `workout:${w.id}` },
  );
}

export type FinishSummary = { durationSeconds: number; sets: number; volumeKg: number; records: import('@forkbell/shared').PersonalRecord[]; offline?: boolean };

/** Finish a workout. Offline, records are worked out when it reaches the server. */
export async function finishWorkout(w: Workout): Promise<{ discarded: boolean; summary: FinishSummary | null }> {
  const finishedAt = new Date().toISOString();
  if (isWaiting(w.id)) stopWaiting();
  const r = await send<{ summary?: FinishSummary; discarded?: boolean }>('POST', `/api/workouts/${w.id}/finish`, { finishedAt }, { label: `Finish ${w.name}` });
  updateCache('/api/workouts/open', () => ({ workout: null }));
  const kept = w.exercises.map((e) => ({ ...e, sets: e.sets.filter((s) => s.done) })).filter((e) => e.sets.length);
  if (!r.queued) {
    if (r.data?.discarded) return { discarded: true, summary: null };
    updateCache(`/api/workouts/${w.id}`, () => undefined); // reload fresh next time
    return { discarded: false, summary: r.data!.summary! };
  }
  if (!kept.length) return { discarded: true, summary: null };
  const finished: Workout = { ...w, finishedAt, exercises: kept };
  writeCache(`/api/workouts/${w.id}`, { workout: finished });
  const sets = kept.flatMap((e) => e.sets).filter((s) => !s.warmup);
  const summary: FinishSummary = {
    durationSeconds: Math.round((instant(finishedAt) - instant(w.startedAt)) / 1000),
    sets: sets.length,
    volumeKg: Math.round(sets.reduce((v, s) => v + setVolumeKg(s), 0)),
    records: [],
    offline: true,
  };
  updateCache<{ workouts: WorkoutSummary[] }>('/api/workouts', (h) => ({
    workouts: [{ id: w.id, date: w.date, name: w.name, startedAt: w.startedAt, finishedAt, exercises: kept.length, sets: summary.sets, volumeKg: summary.volumeKg }, ...(h?.workouts ?? []).filter((x) => x.id !== w.id)],
  }));
  return { discarded: false, summary };
}

export async function discardWorkout(w: Workout) {
  if (isWaiting(w.id)) stopWaiting();
  updateCache('/api/workouts/open', (o: { workout: Workout | null } | undefined) => (o?.workout?.id === w.id ? { workout: null } : o));
  updateCache(`/api/workouts/${w.id}`, () => undefined);
  updateCache<{ workouts: WorkoutSummary[] }>('/api/workouts', (h) => h && { workouts: h.workouts.filter((x) => x.id !== w.id) });
  return send('DELETE', `/api/workouts/${w.id}`, undefined, { label: `Delete ${w.name}` });
}

// Progress ------------------------------------------------------------------------

type ProgressCache = { today: string; weighIns: ({ date: string; weightKg: number; trendKg: number; bodyFat: number | null })[] };

export async function saveWeighIn(date: string, weightKg: number) {
  updateCache<ProgressCache>('/api/progress', (p) => {
    if (!p) return p;
    const raw = [...p.weighIns.filter((w) => w.date !== date).map((w) => ({ date: w.date, weightKg: w.weightKg, bodyFat: w.bodyFat })), { date, weightKg, bodyFat: null }];
    return { ...p, weighIns: weightTrend(raw).map((t) => ({ ...t, bodyFat: null })) };
  });
  return send('PUT', '/api/progress/weigh-ins', { date, weightKg }, { label: 'Weigh-in', coalesceKey: `weigh:${date}` });
}

/**
 * Mark a day finished (everything eaten is logged) or reopen it. Works offline:
 * the day changes here at once and the server catches up. Repeating it is harmless.
 */
export async function setDayFinished(date: string, finished: boolean) {
  updateCache<DiaryDay>(`/api/diary/${date}`, (day) => day && { ...day, complete: finished });
  const r = await send(finished ? 'PUT' : 'DELETE', `/api/diary/${date}/complete`, finished ? {} : undefined, {
    label: finished ? 'Finish the day' : 'Reopen the day',
    coalesceKey: `day-finished:${date}`,
  });
  nudgeReminders();
  return r;
}

// Saved meals, previous meals, several at once ------------------------------------

/** Log several foods into one meal (a saved meal, or a meal from an earlier day). Works offline. */
export async function logItems(date: string, meal: Meal, items: { food: Food; grams: number }[]) {
  for (const it of items) await addEntry({ date, meal, grams: it.grams, food: it.food });
}

/** Save foods as a named meal to log again later. Needs a connection. */
export async function saveMeal(name: string, items: { food: Food; grams: number }[]) {
  const usable = items.filter((i) => !i.food.id.startsWith('pending-'));
  const id = newId();
  const r = await send<{ id: string }>('POST', '/api/meals', { id, name, items: usable.map((i) => ({ foodId: i.food.id, grams: i.grams })) }, { label: `Save ${name}` });
  updateCache<{ meals: SavedMeal[] }>('/api/meals', (m) => m && { meals: [...m.meals, { id: !r.queued ? r.data.id : id, name, items: usable }].sort((a, b) => a.name.localeCompare(b.name)) });
  return r;
}

export async function deleteSavedMeal(m: SavedMeal) {
  updateCache<{ meals: SavedMeal[] }>('/api/meals', (x) => x && { meals: x.meals.filter((y) => y.id !== m.id) });
  return send('DELETE', `/api/meals/${m.id}`, undefined, { label: `Remove ${m.name}` });
}

/**
 * Correct the numbers of one logged food: a copy of the food with the
 * numbers you entered for this amount, and the entry points at it. The
 * original food (and other days that used it) stay as they were.
 */
export async function changeEntryNutrition(entry: DiaryEntry, totals: { kcal: number; protein: number; carbs: number; fat: number }) {
  const k = 100 / entry.grams;
  const old = entry.food.per100;
  const per100 = {
    kcal: Math.round(totals.kcal * k),
    protein: Math.round(totals.protein * k * 10) / 10,
    carbs: Math.round(totals.carbs * k * 10) / 10,
    fat: Math.round(totals.fat * k * 10) / 10,
    fiber: old.fiber ?? null,
    sugar: old.sugar ?? null,
    sodium: old.sodium ?? null,
  };
  const food = await createFood({ name: entry.food.name, brand: entry.food.brand, source: 'custom', per100, servingGrams: entry.food.servingGrams, barcode: null } as Parameters<typeof createFood>[0]);
  updateCache<DiaryDay>(`/api/diary/${entry.date}`, (day) => day && withEntries(day, day.entries.map((e) => (e.id === entry.id ? { ...e, food } : e))));
  return send('PATCH', `/api/diary/${entry.id}`, { foodId: food.id }, { label: `Correct ${entry.food.name}`, coalesceKey: `entry-food:${entry.id}` });
}

// Water ---------------------------------------------------------------------

const waterPath = (date: string) => `/api/wellbeing/water/${date}`;
const waterDay = (date: string): WaterDay => readCache<WaterDay>(waterPath(date)) ?? { date, entries: [], totalMl: 0 };

/** Log a drink. Shows straight away; sent now, or when back online. Returns the new total. */
export async function addWater(date: string, ml: number) {
  const id = newId();
  updateCache<WaterDay>(waterPath(date), (d) => {
    const entries = [...(d ?? waterDay(date)).entries, { id, ml, at: new Date().toISOString() }];
    return { date, entries, totalMl: waterTotal(entries) };
  });
  await send('POST', '/api/wellbeing/water', { id, date, ml }, { label: 'Log water' });
  return waterDay(date).totalMl;
}

/** Take back the last drink of the day. */
export async function undoWater(date: string) {
  const last = waterDay(date).entries.at(-1);
  if (!last) return null;
  updateCache<WaterDay>(waterPath(date), (d) => {
    const entries = (d ?? waterDay(date)).entries.filter((e) => e.id !== last.id);
    return { date, entries, totalMl: waterTotal(entries) };
  });
  await send('DELETE', `/api/wellbeing/water/${last.id}`, undefined, { label: 'Undo water' });
  return last;
}

// Fasting -------------------------------------------------------------------

const FASTS = '/api/wellbeing/fasts';
const fastsNow = (): Fasts => readCache<Fasts>(FASTS) ?? { open: null, recent: [], streak: 0 };

/** Start a fast now, or from when you last ate. Shows straight away; sent now or when back online. */
export async function startFast(targetHours: number, startedAt = new Date().toISOString()) {
  const fast: Fast = { id: newId(), startedAt, endedAt: null, targetHours };
  updateCache<Fasts>(FASTS, (f) => ({ ...(f ?? fastsNow()), open: fast }));
  await send('POST', FASTS, { id: fast.id, startedAt, targetHours }, { label: 'Start fast' });
  return fast;
}

/** End the fast that's going. */
export async function endFast(fast: Fast) {
  const endedAt = new Date().toISOString();
  const ended = { ...fast, endedAt };
  updateCache<Fasts>(FASTS, (f) => {
    const cur = f ?? fastsNow();
    // Reached its goal today: the streak goes up now, not on the next refresh.
    const streak = fastProgress(ended).done ? fastStreak([ended, ...cur.recent], todayLocal(), deviceTimeZone()) : cur.streak;
    return { open: null, recent: [ended, ...cur.recent].slice(0, 10), streak: Math.max(cur.streak, streak) };
  });
  await send('POST', `${FASTS}/${fast.id}/end`, { endedAt }, { label: 'End fast' });
  return ended;
}

/** Take a fast out completely, as if it never started. */
export async function removeFast(fast: Fast) {
  updateCache<Fasts>(FASTS, (f) => ({ ...(f ?? fastsNow()), open: null }));
  await send('DELETE', `${FASTS}/${fast.id}`, undefined, { label: 'Remove fast' });
}

/**
 * Log a workout you already did: saved straight away as finished, on the day
 * and at the times you give, empty or from a program day. Needs a connection.
 */
export async function logPastWorkout(o: { date: string; startedAt: string; finishedAt: string; routineId?: string }) {
  const r = await post<{ workout: Workout }>('/api/workouts', { id: newId(), ...o });
  writeCache(`/api/workouts/${r.workout.id}`, { workout: r.workout });
  return r.workout;
}

/** One serving of one of your foods ("1 bar" = 48 g). Needs a connection; built-in foods can't be changed. */
export async function setFoodServing(foodId: string, servingGrams: number, servingLabel: string | null) {
  const { food } = await patch<{ food: Food }>(`/api/foods/${foodId}/serving`, { servingGrams, servingLabel });
  // Every copy on this phone gets the serving: recent foods, your library, logged days.
  updateCache<RecentFoods>('/api/foods/recent', (r) => r && { ...r, recent: r.recent.map((x) => (x.food.id === foodId ? { ...x, food } : x)), frequent: r.frequent.map((x) => (x.food.id === foodId ? { ...x, food } : x)) });
  updateCache<{ foods: Food[] }>('/api/foods/library', (lib) => lib && { foods: lib.foods.map((f) => (f.id === foodId ? food : f)) });
  for (const path of cachedPaths('/api/diary/')) updateCache<DiaryDay>(path, (day) => day && (day.entries ? { ...day, entries: day.entries.map((e) => (e.food.id === foodId ? { ...e, food } : e)) } : day));
  return food;
}
