// Reading and writing workouts, shared by the training routes. Every function
// takes a transaction from asUser(), so row-level security applies throughout.
import { and, asc, desc, eq, inArray, isNotNull, lt, ne, sql } from 'drizzle-orm';
import { exercises, routineExercises, routines, workoutExercises, workoutSets, workouts, type Tx } from '@forkbell/db';
import { picturePath, preferencesSchema, tidySupersets, trainingTips, type Exercise, type ExerciseHowTo, type PastSession, type Routine, type SaveWorkoutInput, type SetEntry, type Workout, type WorkoutExercise } from '@forkbell/shared';
import { users } from '@forkbell/db';

type ExerciseRow = typeof exercises.$inferSelect;
type SetRow = typeof workoutSets.$inferSelect;

export function toExercise(r: ExerciseRow): Exercise {
  return {
    id: r.id,
    name: r.name,
    muscle: r.muscle,
    equipment: r.equipment,
    kind: r.kind,
    increment: r.increment,
    restSeconds: r.restSeconds,
    custom: r.source === 'custom',
    library: r.library,
    howTo: r.steps.length > 0,
    howToRef: r.howToRef,
    pictures: r.imageCount,
  };
}

/** Steps and picture paths for an exercise, when it has them. */
export function toHowTo(r: ExerciseRow): ExerciseHowTo | null {
  if (!r.steps.length || !r.howToRef) return null;
  return {
    steps: r.steps,
    level: r.level,
    secondary: r.secondaryMuscles.filter((m) => m !== r.muscle),
    images: Array.from({ length: r.imageCount }, (_, n) => picturePath(r.howToRef!, n)),
    credit: 'Steps and pictures: Free Exercise DB (public domain)',
  };
}

export const toSet = (r: Pick<SetRow, 'weightKg' | 'reps' | 'seconds' | 'rpe' | 'warmup' | 'done'> & Partial<Pick<SetRow, 'drop' | 'distanceM'>>): SetEntry => ({
  weightKg: r.weightKg,
  reps: r.reps,
  seconds: r.seconds,
  rpe: r.rpe,
  warmup: r.warmup,
  done: r.done,
  drop: r.drop ?? false,
  distanceM: r.distanceM ?? null,
});

/** Sets grouped by workout_exercise id, in order. */
async function setsFor(tx: Tx, workoutExerciseIds: string[]) {
  const by = new Map<string, SetEntry[]>();
  if (!workoutExerciseIds.length) return by;
  const rows = await tx.select().from(workoutSets).where(inArray(workoutSets.workoutExerciseId, workoutExerciseIds)).orderBy(asc(workoutSets.position));
  for (const r of rows) {
    const list = by.get(r.workoutExerciseId) ?? [];
    list.push(toSet(r));
    by.set(r.workoutExerciseId, list);
  }
  return by;
}

/**
 * The sets from the most recent finished session of each exercise, before a
 * given workout (or before now). Powers the "previous" column and progression.
 */
/** skip: a deload week's dates, whose lighter sets shouldn't set the next targets. */
export async function lastSessions(tx: Tx, exerciseIds: string[], before?: { id: string; startedAt: string }, skip?: { from: string; until: string } | null) {
  const out = new Map<string, SetEntry[]>();
  if (!exerciseIds.length) return out;
  const latest = await tx
    .selectDistinctOn([workoutExercises.exerciseId], { exerciseId: workoutExercises.exerciseId, id: workoutExercises.id })
    .from(workoutExercises)
    .innerJoin(workouts, eq(workouts.id, workoutExercises.workoutId))
    .where(
      and(
        inArray(workoutExercises.exerciseId, exerciseIds),
        isNotNull(workouts.finishedAt),
        ...(before ? [ne(workouts.id, before.id), lt(workouts.startedAt, before.startedAt)] : []),
        ...(skip ? [sql`${workouts.date} not between ${skip.from}::date and ${skip.until}::date`] : []),
      ),
    )
    .orderBy(workoutExercises.exerciseId, desc(workouts.date), desc(workouts.startedAt));
  const sets = await setsFor(tx, latest.map((l) => l.id));
  for (const l of latest) out.set(l.exerciseId, sets.get(l.id) ?? []);
  return out;
}

/** All done sets of these exercises from finished workouts started before this one. */
export async function historyBefore(tx: Tx, exerciseIds: string[], workout: { id: string; startedAt: string }) {
  const out = new Map<string, SetEntry[]>();
  if (!exerciseIds.length) return out;
  const rows = await tx
    .select({ exerciseId: workoutExercises.exerciseId, set: workoutSets })
    .from(workoutSets)
    .innerJoin(workoutExercises, eq(workoutExercises.id, workoutSets.workoutExerciseId))
    .innerJoin(workouts, eq(workouts.id, workoutExercises.workoutId))
    .where(
      and(
        inArray(workoutExercises.exerciseId, exerciseIds),
        isNotNull(workouts.finishedAt),
        ne(workouts.id, workout.id),
        lt(workouts.startedAt, workout.startedAt),
        eq(workoutSets.done, true),
      ),
    );
  for (const r of rows) {
    const list = out.get(r.exerciseId) ?? [];
    list.push(toSet(r.set));
    out.set(r.exerciseId, list);
  }
  return out;
}

/** The last eight finished sessions of each exercise before a workout, newest first, with pain flags. */
export async function recentSessions(tx: Tx, exerciseIds: string[], before: { id: string; startedAt: string }) {
  const out = new Map<string, PastSession[]>();
  if (!exerciseIds.length) return out;
  const rows = await tx
    .select({ we: workoutExercises, date: workouts.date, startedAt: workouts.startedAt })
    .from(workoutExercises)
    .innerJoin(workouts, eq(workouts.id, workoutExercises.workoutId))
    .where(and(inArray(workoutExercises.exerciseId, exerciseIds), isNotNull(workouts.finishedAt), ne(workouts.id, before.id), lt(workouts.startedAt, before.startedAt)))
    .orderBy(desc(workouts.startedAt))
    .limit(exerciseIds.length * 16);
  const picked = new Map<string, typeof rows>();
  for (const r of rows) {
    const list = picked.get(r.we.exerciseId) ?? [];
    if (list.length < 8) picked.set(r.we.exerciseId, [...list, r]);
  }
  const sets = await setsFor(tx, [...picked.values()].flat().map((r) => r.we.id));
  for (const [exId, list] of picked) out.set(exId, list.map((r) => ({ date: r.date, sets: sets.get(r.we.id) ?? [], pain: r.we.pain, painNote: r.we.painNote })));
  return out;
}

export async function loadWorkout(tx: Tx, id: string): Promise<Workout | null> {
  const [w] = await tx.select().from(workouts).where(eq(workouts.id, id)).limit(1);
  if (!w) return null;
  const items = await tx
    .select({ we: workoutExercises, ex: exercises })
    .from(workoutExercises)
    .innerJoin(exercises, eq(exercises.id, workoutExercises.exerciseId))
    .where(eq(workoutExercises.workoutId, id))
    .orderBy(asc(workoutExercises.position));
  const sets = await setsFor(tx, items.map((i) => i.we.id));
  const previous = await lastSessions(tx, [...new Set(items.map((i) => i.ex.id))], { id: w.id, startedAt: w.startedAt });
  // Whose workout it is: someone viewing a shared profile can also see their own row.
  const [me] = await tx.select({ prefs: users.preferences }).from(users).where(eq(users.id, w.userId)).limit(1);
  const prefs = preferencesSchema.parse(me?.prefs ?? {});
  // Pain notes always show; other tips follow the setting and any exercise you hid them for.
  const showTip = (exId: string, t: { kind: string }) => t.kind === 'pain' || (prefs.trainingTips && !prefs.training.hiddenTips.includes(exId));
  const recent = w.finishedAt ? new Map<string, PastSession[]>() : await recentSessions(tx, [...new Set(items.map((i) => i.ex.id))], { id: w.id, startedAt: w.startedAt });
  const list: WorkoutExercise[] = items.map(({ we, ex }) => ({
    exercise: toExercise(ex),
    restSeconds: we.restSeconds,
    targetSets: we.targetSets,
    repMin: we.repMin,
    repMax: we.repMax,
    sets: sets.get(we.id) ?? [],
    previous: previous.get(ex.id) ?? [],
    pain: we.pain,
    painNote: we.painNote,
    superset: we.superset,
    tips: trainingTips(recent.get(ex.id) ?? [], w.date).filter((t) => showTip(ex.id, t)),
  }));
  return { id: w.id, date: w.date, name: w.name, routineId: w.routineId, startedAt: w.startedAt, finishedAt: w.finishedAt, notes: w.notes, exercises: list };
}

/** Replace a workout's exercises and sets with what the app sent. */
export async function saveWorkout(tx: Tx, id: string, input: SaveWorkoutInput) {
  // Times can be fixed afterwards (never in the future); a workout still going can't be finished this way.
  const past = (iso: string) => new Date(Math.min(Date.parse(iso), Date.now())).toISOString();
  const times = {
    // Going: the start only moves later (Start workout), so a device with an older copy can't put the old start back.
    ...(input.startedAt ? { startedAt: sql`case when ${workouts.finishedAt} is null then greatest(${workouts.startedAt}, ${past(input.startedAt)}::timestamptz) else ${past(input.startedAt)}::timestamptz end` } : {}),
    ...(input.finishedAt ? { finishedAt: sql`case when ${workouts.finishedAt} is null then null else ${past(input.finishedAt)}::timestamptz end` } : {}),
  };
  const updated = await tx.update(workouts).set({ name: input.name, date: input.date, notes: input.notes, ...times } as Partial<typeof workouts.$inferInsert>).where(eq(workouts.id, id)).returning({ id: workouts.id });
  if (!updated.length) return false;
  await tx.delete(workoutExercises).where(eq(workoutExercises.workoutId, id)); // sets go with them
  const groups = tidySupersets(input.exercises.map((e) => e.superset ?? null));
  for (const [position, e] of input.exercises.entries()) {
    const [we] = await tx
      .insert(workoutExercises)
      .values({ workoutId: id, exerciseId: e.exerciseId, position, restSeconds: e.restSeconds, targetSets: e.targetSets, repMin: e.repMin, repMax: e.repMax, pain: e.pain ?? false, painNote: e.painNote ?? null, superset: groups[position] ?? null } as typeof workoutExercises.$inferInsert)
      .returning({ id: workoutExercises.id });
    if (e.sets.length) {
      await tx.insert(workoutSets).values(e.sets.map((s, i) => ({ workoutExerciseId: we!.id, position: i, ...s, drop: Boolean(s.drop) && !s.warmup, distanceM: s.distanceM ?? null }) as typeof workoutSets.$inferInsert));
    }
  }
  return true;
}

export async function loadRoutines(tx: Tx, programIds: string[]): Promise<Map<string, Routine[]>> {
  const out = new Map<string, Routine[]>();
  if (!programIds.length) return out;
  const rs = await tx.select().from(routines).where(inArray(routines.programId, programIds)).orderBy(asc(routines.position));
  const items = rs.length
    ? await tx
        .select({ re: routineExercises, ex: exercises })
        .from(routineExercises)
        .innerJoin(exercises, eq(exercises.id, routineExercises.exerciseId))
        .where(inArray(routineExercises.routineId, rs.map((r) => r.id)))
        .orderBy(asc(routineExercises.position))
    : [];
  for (const r of rs) {
    const list = out.get(r.programId) ?? [];
    list.push({
      id: r.id,
      name: r.name,
      position: r.position,
      exercises: items
        .filter((i) => i.re.routineId === r.id)
        .map(({ re, ex }) => ({ exercise: toExercise(ex), sets: re.sets, repMin: re.repMin, repMax: re.repMax, restSeconds: re.restSeconds, superset: re.superset })),
    });
    out.set(r.programId, list);
  }
  return out;
}

/** The routine after the one you last finished, so a missed day shifts the plan instead of skipping a session. */
export async function nextRoutineId(tx: Tx, list: Routine[]): Promise<string | null> {
  if (!list.length) return null;
  const [last] = await tx
    .select({ routineId: workouts.routineId })
    .from(workouts)
    .where(and(inArray(workouts.routineId, list.map((r) => r.id)), isNotNull(workouts.finishedAt)))
    .orderBy(desc(workouts.finishedAt))
    .limit(1);
  const i = last ? list.findIndex((r) => r.id === last.routineId) : -1;
  return list[(i + 1) % list.length]!.id;
}

export const volumeSql = sql<number>`coalesce(sum(case when ${workoutSets.done} and not ${workoutSets.warmup} then ${workoutSets.weightKg} * ${workoutSets.reps} end), 0)::float8`;

/** True when Postgres refused a row because its exercise isn't yours or built in. */
export function isMissingExercise(err: unknown): boolean {
  for (let e: unknown = err; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause) {
    if (String((e as { message?: unknown }).message ?? '').includes('exercise not found')) return true;
  }
  return false;
}

/**
 * What a starting weight is worked out from: your best estimated one-rep max
 * per lift (working sets of 10 reps or fewer, Epley), latest bodyweight and sex.
 * Row-level security keeps it to the signed-in person.
 */
export async function startingContext(tx: Tx, userId: string) {
  const rows = await tx.execute<{ name: string; e1rm: number }>(sql`
    select e.name, max(s.weight_kg * (1 + s.reps / 30.0))::float as e1rm
    from workout_sets s
    join workout_exercises we on we.id = s.workout_exercise_id
    join workouts w on w.id = we.workout_id
    join exercises e on e.id = we.exercise_id
    where w.finished_at is not null and s.done and not s.warmup and not s.drop_set
      and s.weight_kg > 0 and s.reps between 1 and 10
    group by e.name`);
  const [w] = await tx.execute<{ kg: number }>(sql`select weight_kg::float as kg from weigh_ins where user_id = ${userId} order by date desc limit 1`);
  const [me] = await tx.select({ prefs: users.preferences }).from(users).where(eq(users.id, userId)).limit(1);
  return {
    known: Object.fromEntries([...rows].map((r) => [r.name, Number(r.e1rm)])),
    bodyweightKg: w ? Number(w.kg) : null,
    sex: preferencesSchema.parse(me?.prefs ?? {}).body.sex,
  };
}
