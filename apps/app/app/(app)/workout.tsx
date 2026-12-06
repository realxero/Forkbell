import { useCallback, useEffect, useRef, useState } from 'react';
import type { ScrollViewInstance } from 'react-native';
import { AccessibilityInfo, Animated, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, useWindowDimensions, Vibration, View } from 'react-native';
import { Pressable } from '../../components/Tap';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { afterSet, bigJump, instant, recoveredAt, restAdvice, restCue, setFeedback, cardioKcal, distanceText, durationText, fromDistanceUnit, paceText, parseDuration, toDistanceUnit, leaveSuperset, linkWithNext, nextSetKind, parseSpokenSet, supersetLetter, supersetRun, tidySupersets, volumeComparison, type Exercise, type PersonalRecord, type SetEntry, type Workout, type WorkoutExercise } from '@forkbell/shared';
import { TextInput } from 'react-native';
import { api } from '../../lib/api';
import { cachedGet, readCache, writeCache } from '../../lib/sync';
import { discardWorkout, finishWorkout, saveWorkout, isWaiting, stopWaiting, type FinishSummary } from '../../lib/actions';
import { confirm } from '../../lib/confirm';
import { formatDuration, useUnit } from '../../lib/units';
import { Elapsed } from '../../components/Elapsed';
import { ExercisePicker } from '../../components/ExercisePicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import { SwapSheet } from '../../components/SwapSheet';
import { showToast } from '../../lib/toast';
import { playSound, unlockAudio } from '../../lib/sounds';
import { PlateCalculator, defaultBarId } from '../../components/PlateCalculator';
import { FinishScreen } from '../../components/FinishScreen';
import { BARS, DEFAULT_PLATES, fromKg, toKg, usesPlates, warmupSets } from '@forkbell/shared';
import { FormCheck } from '../../components/FormCheck';
import { HowToSheet } from '../../components/HowTo';
import { useTrainingSetup } from '../../lib/training-setup';
import { PAD_HEIGHT, SetPad, type PadKey } from '../../components/SetPad';
import { Thumb } from '../../components/ExercisePicker';
import { color, radius, space, type, textSize } from '../../lib/theme';
import { Check } from '../../components/Check';
import { useReduceMotion } from '../../lib/motion';
import { SkeletonCards } from '../../components/Skeleton';
import { buttons } from '../../lib/buttons';
import { haptic, hapticsOn } from '../../lib/haptics';
import { cancelRestAlert, scheduleRestAlert } from '../../lib/reminders';
import { WorkoutBell } from '../../components/WorkoutBell';
import { VoiceButton, voiceAvailable } from '../../components/VoiceButton';
import { WhenCard } from '../../components/WhenCard';
import { useLiveHeartRate } from '../../lib/heart';
import { ExerciseMenu } from '../../components/ExerciseMenu';
import { SwipeRow } from '../../components/SwipeRow';
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { speak } from '../../lib/speak';
import { workoutActivity } from '../../lib/live-activity';
import { latestHeartRate, latestRestingHeartRate } from '../../lib/health';
import { getHealthSettings, healthSupported } from '../../lib/health-sync';

/** "bench press, set 3, 185 pounds for 8": what's next, for the rest coach and the notification. */
function nextLabel(list: WorkoutExercise[], i: number | null, unit: 'lb' | 'kg', show: (kg: number | null) => string): string | null {
  if (i === null) return null;
  const e = list[i];
  if (!e) return null;
  const k = e.sets.findIndex((x) => !x.done);
  if (k < 0) return e.exercise.name;
  const n = e.sets.slice(0, k + 1).filter((x) => !x.warmup && !x.drop).length;
  const ph = placeholderFor(e, k);
  const set = e.sets[k]!;
  const kg = set.weightKg ?? ph.weightKg;
  const reps = set.reps ?? ph.reps;
  const kind = set.warmup ? 'warm-up' : set.drop ? 'drop set' : `set ${n}`;
  const load = e.exercise.kind === 'weight' && kg ? `, ${show(kg)} ${unit === 'lb' ? 'pounds' : 'kilos'}${reps ? ` for ${reps}` : ''}` : reps && e.exercise.kind === 'bodyweight' ? `, ${reps} reps` : '';
  return `${e.exercise.name.toLowerCase()}, ${kind}${load}`;
}

/** "Bench press, set 2": short enough for the lock screen card. */
function nextShort(list: WorkoutExercise[], i: number | null): string | null {
  const e = i === null ? null : list[i];
  if (!e) return null;
  const k = e.sets.findIndex((x) => !x.done);
  if (k < 0) return e.exercise.name;
  const set = e.sets[k]!;
  const n = e.sets.slice(0, k + 1).filter((x) => !x.warmup && !x.drop).length;
  return `${e.exercise.name}, ${set.warmup ? 'warm-up' : set.drop ? 'drop set' : `set ${n}`}`;
}

/** The boxes in a set row, left to right, for each kind of exercise. */
type Field = 'weight' | 'reps' | 'rpe' | 'seconds' | 'minutes' | 'distance';
const FIELDS: Record<string, Field[]> = { time: ['seconds'], cardio: ['minutes', 'distance'] };
const fieldsFor = (kind: string): Field[] => FIELDS[kind] ?? ['weight', 'reps', 'rpe'];
type UnitsT = { unit: 'lb' | 'kg'; show: (kg: number | null) => string; read: (t: string) => number | null };

/** What a box shows for a set. */
function fieldText(set: SetEntry, f: Field, units: UnitsT): string {
  if (f === 'weight') return units.show(set.weightKg);
  if (f === 'reps') return set.reps === null ? '' : String(set.reps);
  if (f === 'rpe') return set.rpe === null ? '' : String(set.rpe);
  if (f === 'seconds') return set.seconds === null ? '' : String(set.seconds);
  if (f === 'minutes') return set.seconds === null ? '' : durationText(set.seconds);
  return set.distanceM == null ? '' : String(Math.round(toDistanceUnit(set.distanceM, units.unit) * 100) / 100);
}

/** The greyed hint in an empty box: last time, the set above, or the rep range. */
function fieldHint(e: WorkoutExercise, k: number, f: Field, units: UnitsT): string {
  const ph = placeholderFor(e, k);
  if (f === 'weight') return ph.weightKg ? units.show(ph.weightKg) : e.exercise.kind === 'bodyweight' ? '0' : '';
  if (f === 'reps') return ph.reps ? String(ph.reps) : '';
  if (f === 'rpe') return '–';
  if (f === 'seconds') return ph.seconds ? String(ph.seconds) : '0';
  if (f === 'minutes') return ph.seconds ? durationText(ph.seconds) : 'min';
  return ph.distanceM ? String(Math.round(toDistanceUnit(ph.distanceM, units.unit) * 100) / 100) : '–';
}

/** What typing in a box changes on the set (an empty box clears it). */
function fieldPatch(f: Field, t: string, units: UnitsT): Partial<SetEntry> {
  const v = Number(t.replace(',', '.'));
  if (f === 'weight') return { weightKg: units.read(t) };
  if (f === 'reps') return { reps: t.trim() ? Math.min(1000, Math.max(0, Math.round(v) || 0)) : null };
  if (f === 'rpe') return { rpe: t.trim() && v >= 1 && v <= 10 ? Math.round(v * 2) / 2 : null };
  if (f === 'seconds') return { seconds: t.trim() ? Math.min(86400, Math.max(0, Math.round(v) || 0)) : null };
  if (f === 'minutes') return { seconds: parseDuration(t) };
  return { distanceM: t.trim() && v > 0 ? Math.round(fromDistanceUnit(v, units.unit)) : null };
}

/** The pad's − / + step for a box. */
const stepFor = (f: Field, unit: 'lb' | 'kg') => (f === 'weight' ? (unit === 'lb' ? 5 : 2.5) : f === 'rpe' ? 0.5 : f === 'seconds' ? 5 : f === 'distance' ? 0.1 : 1);
/** The pad's separator key: a decimal point, a colon for minutes, none for whole numbers. */
const sepFor = (f: Field): '.' | ':' | null => (f === 'reps' || f === 'seconds' ? null : f === 'minutes' ? ':' : '.');
const fieldName = (f: Field, unit: 'lb' | 'kg') => (f === 'weight' ? unit : f === 'rpe' ? 'RPE' : f === 'distance' ? (unit === 'lb' ? 'miles' : 'km') : f);

/** A rest kept on the phone, so leaving the workout screen doesn't lose it. */
type KeptRest = { end: number; total: number; next: string | null; short: string | null; planned: number; startedAt: number; at?: number | null };
const restKey = (workoutId: string) => `device:rest:${workoutId}`;

/**
 * What an empty box means: the same set last time, else the set above, else
 * the bottom of the rep range. Shown greyed out, and used when you tick.
 */
function placeholderFor(e: WorkoutExercise, k: number) {
  const prev = e.previous[k];
  const above = e.sets[k - 1];
  return {
    weightKg: prev?.weightKg ?? above?.weightKg ?? null,
    reps: prev?.reps ?? above?.reps ?? e.repMin ?? null,
    seconds: prev?.seconds ?? above?.seconds ?? null,
    distanceM: prev?.distanceM ?? above?.distanceM ?? null,
  };
}

type Summary = FinishSummary;
const blankSet = (): SetEntry => ({ weightKg: null, reps: null, seconds: null, rpe: null, warmup: false, done: false });

export default function WorkoutScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const units = useUnit();
  const [canSpeakSets] = useState(voiceAvailable);
  const { me, refreshMe } = useAuth();
  const voice = me?.preferences.workoutVoice ?? 'off';
  /** the rest coach: what's been said this rest, and the rest's plan */
  const told = useRef(new Set<string>());
  const restPlan = useRef({ planned: readCache<KeptRest | null>(restKey(id))?.planned ?? 0, startedAt: readCache<KeptRest | null>(restKey(id))?.startedAt ?? 0 });
  const [hr, setHr] = useState<{ bpm: number; at: number } | null>(null);
  const [recoveredBpm, setRecoveredBpm] = useState(recoveredAt(null, null));
  const [w, setW] = useState<Workout | null>(null);
  /** a Bluetooth heart-rate sensor picked in Training setup, connected while the workout is going */
  const sensor = useLiveHeartRate(Boolean(w && !w.finishedAt));
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved');
  const [picker, setPicker] = useState(false);
  /** when set, the picker swaps this exercise instead of adding one */
  const [swapIndex, setSwapIndex] = useState<number | null>(null);
  /** the ranked swap suggestions, for this exercise */
  const [swapSheet, setSwapSheet] = useState<number | null>(null);
  /** "How to do it" for this exercise, over the workout */
  const [howToFor, setHowToFor] = useState<Exercise | null>(null);
  /** which exercise card is being filmed for a form check */
  const [formFor, setFormFor] = useState<number | null>(null);
  /** the exercise card the plate calculator is open for */
  const [platesFor, setPlatesFor] = useState<number | null>(null);
  const training = useTrainingSetup();
  const [menu, setMenu] = useState<number | null>(null);
  // A rest survives leaving the screen (another tab, the lock screen, even the app closing):
  // it's kept on the phone per workout and picked up again here.
  const kept = useRef(readCache<KeptRest | null>(restKey(id)) ?? null).current;
  const keptLive = kept && kept.end > Date.now() ? kept : null;
  const [restEnd, setRestEnd] = useState<number | null>(keptLive?.end ?? null);
  const [restTotal, setRestTotal] = useState(keptLive?.total ?? 0);
  const [now, setNow] = useState(Date.now());
  const [summary, setSummary] = useState<Summary | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const [skipWarmup, setSkipWarmup] = useState(false);
  /** the box the number pad is typing into */
  const [pad, setPad] = useState<{ i: number; k: number; f: Field; text: string; fresh: boolean } | null>(null);
  const scroller = useRef<ScrollViewInstance>(null);
  const scrollY = useRef(0);
  const tapY = useRef(0);
  const insets = useSafeAreaInsets();
  const { height: winH } = useWindowDimensions();

  const latest = useRef<Workout | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef<Promise<void> | null>(null);

  useEffect(() => {
    cachedGet<{ workout: Workout }>(`/api/workouts/${id}`).then(
      (r) => {
        latest.current = r.workout;
        setW(r.workout);
      },
      (e) => setError(e instanceof Error ? e.message : String(e)),
    );
  }, [id]);

  // The rest timer's clock. It only ticks while resting, so the whole screen
  // isn't redrawn twice a second mid-set; the elapsed time keeps its own
  // clock in <Elapsed>.
  // ponytail: the screen still redraws every tick during a rest; move the rest bar and coach into their own component if that ever stutters.
  const resting0 = restEnd !== null;
  useEffect(() => {
    if (!resting0) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [resting0]);
  const restLeft = restEnd ? Math.max(0, Math.ceil((restEnd - now) / 1000)) : null;
  // Rest over: a flash across the screen too (Settings → Training setup), for a gym too loud to hear it.
  const flash = useRef(new Animated.Value(0)).current;
  const flashOn = me?.preferences.restFlash !== false;
  const still = useReduceMotion();
  useEffect(() => {
    if (restEnd && restLeft === 0) {
      if (hapticsOn()) haptic.alert();
      else Vibration.vibrate(500);
      playSound('rest');
      AccessibilityInfo.announceForAccessibility('Rest over. Next set.');
      if (flashOn) {
        flash.setValue(0);
        // With Reduce Motion: one slow, soft fade instead of two quick flashes.
        const pulse = still
          ? [Animated.timing(flash, { toValue: 0.45, duration: 600, useNativeDriver: true }), Animated.timing(flash, { toValue: 0, duration: 900, useNativeDriver: true })]
          : [Animated.timing(flash, { toValue: 1, duration: 220, useNativeDriver: true }), Animated.timing(flash, { toValue: 0, duration: 380, useNativeDriver: true })];
        Animated.sequence(still ? pulse : [...pulse, ...pulse]).start();
      }
      const t = setTimeout(() => setRestEnd(null), 4000);
      return () => clearTimeout(t);
    }
  }, [restEnd, restLeft]);
  // Say when a rest starts (once, not every second), for someone not looking at the screen.
  const resting = restEnd !== null && restLeft !== 0;
  useEffect(() => {
    if (resting && restLeft !== null) AccessibilityInfo.announceForAccessibility(`Resting ${formatDuration(restLeft)}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resting]);

  // The phone buzzes when the rest is up, even locked or with Forkbell in the background.
  // Leaving the screen keeps it; Skip, Finish and Discard cancel it.
  const restNext = useRef<string | null>(keptLive?.next ?? null);
  const restShort = useRef<string | null>(keptLive?.short ?? null);
  // Which exercise is next. The words are worked out from the live workout, so changing
  // the next set's weight or reps during the rest shows up on the timer and the alert.
  const restAt = useRef<number | null>(keptLive?.at ?? null);
  if (restEnd && w && restAt.current !== null) {
    restNext.current = nextLabel(w.exercises, restAt.current, units.unit, units.show) ?? restNext.current;
    restShort.current = nextShort(w.exercises, restAt.current) ?? restShort.current;
  }
  const nextNow = restEnd ? restNext.current : null;
  useEffect(() => {
    if (restEnd) void scheduleRestAlert(restEnd, restNext.current).catch(() => {});
    else void cancelRestAlert();
    writeCache(restKey(id), restEnd ? ({ end: restEnd, total: restTotal, next: restNext.current, short: restShort.current, planned: restPlan.current.planned, startedAt: restPlan.current.startedAt, at: restAt.current } satisfies KeptRest) : null);
  }, [restEnd, nextNow]); // eslint-disable-line react-hooks/exhaustive-deps

  // The lock screen card (iPhone Live Activity): sets done, or the rest countdown and what's next.
  // It stays up when you leave this screen; finishing or discarding takes it down.
  const setsDone = w ? w.exercises.flatMap((e) => e.sets).filter((s) => s.done).length : 0;
  const setsAll = w ? w.exercises.flatMap((e) => e.sets).length : 0;
  const live = !!w && !w.finishedAt && !summary;
  useEffect(() => {
    if (!live) return workoutActivity(null);
    workoutActivity({ title: w!.name, subtitle: restEnd ? `Rest${restShort.current ? ` · ${restShort.current}` : ''}` : `${setsDone} of ${setsAll} sets`, restEnd });
  }, [live, w?.name, restEnd, setsDone, setsAll]); // eslint-disable-line react-hooks/exhaustive-deps

  // Heart rate (iPhone with Apple Health connected): your recovered rate once, then the newest reading every few seconds while resting.
  const hrOn = healthSupported && getHealthSettings().connected;
  useEffect(() => {
    if (!hrOn) return;
    const age = me?.preferences.body.birthYear ? new Date().getFullYear() - me.preferences.body.birthYear : null;
    void latestRestingHeartRate().then((r) => setRecoveredBpm(recoveredAt(r, age)));
  }, [hrOn, me?.preferences.body.birthYear]);
  useEffect(() => {
    if (!hrOn || !restEnd || sensor.state === 'connected') return; // the sensor is enough
    let live = true;
    const read = () => void latestHeartRate().then((r) => live && setHr(r));
    read();
    const t = setInterval(read, 5000);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [hrOn, restEnd !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  // A Bluetooth sensor (Training setup) gives a reading every second; otherwise Apple Health's newest.
  const hrNewest = sensor.reading && (!hr || sensor.reading.at >= hr.at) ? sensor.reading : hr;
  const hrFresh = hrNewest && now - hrNewest.at <= 60_000 ? hrNewest : null;

  // The screen stays on while a workout is going (Settings → Training setup), so the timer is always there.
  const awake = Boolean(w && !w.finishedAt) && me?.preferences.keepAwake !== false;
  useEffect(() => {
    if (!awake) return;
    // Only let go of a wake lock that was really taken: on the web it can be refused
    // (a hidden tab, an older browser), and letting go of one never taken throws.
    let held = false;
    let live = true;
    activateKeepAwakeAsync('workout').then(
      () => {
        held = true;
        if (!live) release();
      },
      () => {},
    );
    const release = () => {
      if (!held) return;
      held = false;
      Promise.resolve()
        .then(() => deactivateKeepAwake('workout'))
        .catch(() => {});
    };
    return () => {
      live = false;
      release();
    };
  }, [awake]);

  /** Reps per side for an exercise (lunges, single-arm rows): just how they're shown and said. */
  const perSide = new Set(me?.preferences.training.perSide ?? []);
  const togglePerSide = async (exerciseId: string) => {
    if (!me) return;
    setMenu(null);
    const list = me.preferences.training.perSide ?? [];
    const next = list.includes(exerciseId) ? list.filter((x) => x !== exerciseId) : [...list, exerciseId];
    await put('/api/me/preferences', { ...me.preferences, training: { ...me.preferences.training, perSide: next } }).catch(() => {});
    await refreshMe();
  };

  // The rest coach: timing cues, and a nudge from your heart rate when it's fresh.
  useEffect(() => {
    if (!restEnd || voice === 'off') return;
    const left = Math.max(0, Math.ceil((restEnd - now) / 1000));
    const plan = restPlan.current;
    const say = (key: string, text: string) => {
      if (told.current.has(key)) return;
      told.current.add(key);
      void speak(text);
    };
    const advice = restAdvice({ plannedSeconds: plan.planned, elapsedSeconds: Math.round((now - plan.startedAt) / 1000), secondsLeft: left, hr: hrFresh?.bpm ?? null, hrAgeSeconds: hrFresh ? Math.round((now - hrFresh.at) / 1000) : null, recoveredBpm, told: told.current });
    if (advice.extendSeconds) {
      const extra = advice.extendSeconds;
      setRestEnd((t) => (t ? t + extra * 1000 : t));
      setRestTotal((t) => t + extra);
      say('too-soon', advice.say!);
      return;
    }
    if (advice.say && advice.state === 'ready') say('ready-early', advice.say);
    const cue = restCue(left, plan.planned, restNext.current);
    if (cue) say(cue.key, cue.say);
  }, [now, restEnd, voice, hrFresh, recoveredBpm]);

  // Saving: the whole session goes up shortly after each change.
  const save = useCallback(async () => {
    const cur = latest.current;
    if (!cur) return;
    setSaveState('saving');
    try {
      // Saved on the device right away; sent now, or later if there's no signal.
      await saveWorkout(cur);
      setSaveState(latest.current === cur ? 'saved' : 'saving');
    } catch (e) {
      setSaveState('error');
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  const flush = useCallback(async () => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
      inFlight.current = save();
    }
    await inFlight.current;
  }, [save]);
  useEffect(() => () => void flush(), [flush]); // leaving the screen saves too

  const update = (fn: (w: Workout) => Workout) => {
    setW((prev) => {
      if (!prev) return prev;
      const next = fn(prev);
      latest.current = next;
      return next;
    });
    setSaveState('saving');
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      inFlight.current = save();
    }, 700);
  };
  const updateExercise = (i: number, fn: (e: WorkoutExercise) => WorkoutExercise) =>
    update((w) => ({ ...w, exercises: w.exercises.map((e, j) => (j === i ? fn(e) : e)) }));
  const updateSet = (i: number, k: number, patch: Partial<SetEntry>) =>
    updateExercise(i, (e) => ({ ...e, sets: e.sets.map((s, j) => (j === k ? { ...s, ...patch } : s)) }));

  /** Tick a set. Empty boxes take what the placeholders showed, so a repeat of last time is one tap. */
  // Not started yet: the clock waits for Start workout, or for the first set you tick.
  const [waiting, setWaiting] = useState(() => isWaiting(id));
  const begin = () => {
    stopWaiting();
    setWaiting(false);
    haptic.tap();
    update((x) => ({ ...x, startedAt: new Date().toISOString() }));
  };
  const toggleDone = (i: number, k: number, given: Partial<SetEntry> = {}) => {
    const e = w!.exercises[i]!;
    const s = { ...e.sets[k]!, ...given };
    if (waiting && !w!.finishedAt) begin(); // finished elsewhere: never move its start
    if (e.sets[k]!.done) return updateSet(i, k, { done: false });
    const ph = placeholderFor(e, k);
    const patch: Partial<SetEntry> = { ...given, done: true };
    haptic.tap();
    unlockAudio(); // browsers only allow sound after a tap
    if (e.exercise.kind === 'time' || e.exercise.kind === 'cardio') {
      const secs = s.seconds ?? ph.seconds;
      if (!secs) return setHint(e.exercise.kind === 'cardio' ? 'Enter the minutes first.' : 'Enter the time first.');
      patch.seconds = secs;
      if (e.exercise.kind === 'cardio' && s.distanceM == null && ph.distanceM) patch.distanceM = ph.distanceM;
    } else {
      const reps = s.reps ?? ph.reps;
      if (!reps) return setHint('Enter the reps first.');
      patch.reps = reps;
      if (s.weightKg === null && ph.weightKg) patch.weightKg = ph.weightKg;
      if (e.exercise.kind === 'weight' && (patch.weightKg ?? s.weightKg) === null) return setHint('Enter the weight first.');
    }
    setHint(null);
    updateSet(i, k, patch);
    if (w!.finishedAt) return;
    // What now: straight into a drop set, on to the next exercise of a superset,
    // or a rest (after a superset's last exercise, the longest rest of the group).
    const list = w!.exercises.map((x, j) => (j === i ? { ...x, sets: x.sets.map((y, m) => (m === k ? { ...y, ...patch } : y)) } : x));
    const then = afterSet(list, i, k);
    const nextName = then.next === null ? null : list[then.next]!.exercise.name;
    if (then.why === 'drop') {
      setRestEnd(null);
      showToast('Drop set: lighten the weight and go, no rest.');
      return;
    }
    if (then.why === 'superset') {
      setRestEnd(null);
      showToast(`Superset: straight on to ${nextName}.`);
      return;
    }
    // A few words after a set that beats last time (Timings and encouragement).
    const doneSet = { ...s, ...patch };
    if (voice === 'coach' && !doneSet.warmup && !doneSet.drop && (e.exercise.kind === 'weight' || e.exercise.kind === 'bodyweight')) {
      const working = e.previous.filter((x) => !x.warmup && !x.drop);
      const n = e.sets.slice(0, k + 1).filter((x) => !x.warmup && !x.drop).length;
      const line = setFeedback({
        reps: doneSet.reps,
        weightKg: doneSet.weightKg,
        previous: working[n - 1] ?? null,
        repMax: e.repMax,
        bestWeightKg: working.length ? Math.max(...working.map((x) => x.weightKg ?? 0)) : null,
        lastSetOfExercise: !e.sets.some((x, j) => j !== k && !x.done),
        exerciseName: e.exercise.name.toLowerCase(),
      });
      if (line) void speak(line);
    }
    if (then.rest > 0) {
      // For the notification and the coach: another set of this, or the next exercise.
      restAt.current = then.next;
      restNext.current = nextLabel(list, then.next, units.unit, units.show) ?? nextName;
      restShort.current = nextShort(list, then.next);
      told.current = new Set();
      restPlan.current = { planned: then.rest, startedAt: Date.now() };
      setRestTotal(then.rest);
      setRestEnd(Date.now() + then.rest * 1000);
    }
  };

  /** "100 for 8", "same again": tick the next set with what was said. Undo is on the toast. */
  const [heard, setHeard] = useState<string | null>(null);
  const logSpoken = (text: string) => {
    setHeard(null);
    const list = w!.exercises;
    const at = restAt.current;
    const i = at !== null && list[at]?.sets.some((x) => !x.done) ? at : list.findIndex((e) => e.sets.some((x) => !x.done));
    if (i < 0) return showToast('Every set is ticked. Add a set first.');
    const e = list[i]!;
    const k = e.sets.findIndex((x) => !x.done);
    const got = parseSpokenSet(text, units.unit, e.exercise.kind);
    if (!got) return showToast(text ? `Didn’t catch a set in “${text}”. Try “100 for 8” or “same again”.` : 'Didn’t hear anything. Try “100 for 8”.');
    // "Same again" repeats the set you just did here; with none done yet, the planned one.
    const lastDone = e.sets.filter((x) => x.done).at(-1);
    const { same, ...said } = got;
    const given: Partial<SetEntry> = same && lastDone ? { weightKg: lastDone.weightKg, reps: lastDone.reps, seconds: lastDone.seconds } : said;
    const before = e.sets[k]!;
    const ph = placeholderFor(e, k);
    const weightKg = given.weightKg ?? before.weightKg ?? ph.weightKg;
    const reps = given.reps ?? before.reps ?? ph.reps;
    const seconds = given.seconds ?? before.seconds ?? ph.seconds;
    const timed = e.exercise.kind === 'time' || e.exercise.kind === 'cardio';
    toggleDone(i, k, given);
    // toggleDone shows a hint and stops when something is missing.
    if (timed ? !seconds : !reps || (e.exercise.kind === 'weight' && weightKg === null)) return;
    const what = timed ? durationText(seconds!) : `${e.exercise.kind === 'weight' ? `${units.label(weightKg)} × ` : ''}${reps}${e.exercise.kind === 'weight' ? '' : ' reps'}`;
    if (voice !== 'off') void speak(`${what.replace('×', 'for')}. Logged.`);
    showToast(`${e.exercise.name}: ${what}`, { action: { label: 'Undo', run: () => updateSet(i, k, before) } });
  };

  /** Superset numbers changed by hand (link, leave) or by moving and removing: keep them tidy. */
  const withGroups = (list: WorkoutExercise[], groups: (number | null)[]) => list.map((x, j) => ({ ...x, superset: groups[j] ?? null }));
  const tidy = (list: WorkoutExercise[]) => withGroups(list, tidySupersets(list.map((x) => x.superset ?? null)));
  const linkNext = (i: number) => {
    setMenu(null);
    haptic.tap();
    update((w) => ({ ...w, exercises: withGroups(w.exercises, linkWithNext(w.exercises.map((x) => x.superset ?? null), i)) }));
  };
  const unlink = (i: number) => {
    setMenu(null);
    update((w) => ({ ...w, exercises: withGroups(w.exercises, leaveSuperset(w.exercises.map((x) => x.superset ?? null), i)) }));
  };

  /** Swap in place: same sets and targets, the new exercise's own history and tips. */
  const swapAt = async (i: number, ex: Exercise) => {
      let previous: SetEntry[] = [];
      try {
        previous = (await api<{ sessions: { sets: SetEntry[] }[] }>(`/api/exercises/${ex.id}`)).sessions[0]?.sets ?? [];
      } catch {
        /* not essential */
      }
      return updateExercise(i, (x) => ({ ...x, exercise: ex, restSeconds: ex.restSeconds, previous, tips: [], pain: false, painNote: null, sets: x.sets.map((s) => ({ ...s, weightKg: null, done: false })) }));
  };

  const addExercise = async (ex: Exercise) => {
    setPicker(false);
    if (swapIndex !== null) {
      const i = swapIndex;
      setSwapIndex(null);
      return swapAt(i, ex);
    }
    // What you did last time fills the "previous" column straight away.
    let previous: SetEntry[] = [];
    let tips: WorkoutExercise['tips'] = [];
    try {
      const r = await api<{ sessions: { sets: SetEntry[] }[]; tips?: WorkoutExercise['tips'] }>(`/api/exercises/${ex.id}`);
      previous = r.sessions[0]?.sets ?? [];
      tips = r.tips ?? [];
    } catch {
      /* not essential */
    }
    const count = Math.max(1, previous.filter((s) => !s.warmup).length);
    update((w) => ({
      ...w,
      exercises: [...w.exercises, { exercise: ex, restSeconds: ex.restSeconds, targetSets: null, repMin: null, repMax: null, sets: Array.from({ length: count }, blankSet), previous, tips }],
    }));
  };

  const move = (i: number, by: number) =>
    update((w) => {
      const list = [...w.exercises];
      const j = i + by;
      if (j < 0 || j >= list.length) return w;
      [list[i], list[j]] = [list[j]!, list[i]!];
      // Moving out of a superset leaves it; moving within one keeps it.
      return { ...w, exercises: tidy(list) };
    });

  /** The weight of the next working set: what's typed in, else last time's top set. */
  const nextWorkingWeight = (e: WorkoutExercise) =>
    e.sets.find((x) => !x.done && !x.warmup && !x.drop && x.weightKg)?.weightKg ??
    e.sets.find((x) => !x.warmup && !x.drop && x.weightKg)?.weightKg ??
    [...e.previous].filter((x) => !x.warmup && !x.drop && x.weightKg).sort((a, b) => (b.weightKg ?? 0) - (a.weightKg ?? 0))[0]?.weightKg ??
    null;

  /** Ramp-up sets before the working weight, loadable with your plates and the bar you use. */
  const addWarmups = (i: number) => {
    const e = w!.exercises[i]!;
    // Bodyweight and holds: an easier set or two first (half the reps or the time, then half the added weight).
    if (e.exercise.kind !== 'weight') {
      const at = Math.max(0, e.sets.findIndex((x) => !x.warmup));
      const ph = placeholderFor(e, at);
      const timed = e.exercise.kind === 'time';
      const added = e.sets[at]?.weightKg ?? ph.weightKg ?? 0;
      const easy = { reps: timed ? null : Math.max(3, Math.round((e.sets[at]?.reps ?? ph.reps ?? 8) / 2)), seconds: timed ? Math.max(10, Math.round((e.sets[at]?.seconds ?? ph.seconds ?? 30) / 2)) : null };
      const warm = [{ ...easy, weightKg: timed ? null : 0 }, ...(added > 0 ? [{ ...easy, reps: easy.reps && 3, weightKg: Math.round(added / 2) }] : [])];
      updateExercise(i, (x) => ({ ...x, sets: [...warm.map((ws) => ({ ...ws, rpe: null, warmup: true, done: false })), ...x.sets.filter((st) => !st.warmup)] }));
      return haptic.tap();
    }
    const kg = nextWorkingWeight(e);
    if (!kg) return setHint('Enter your working weight first, then tap Warm-up sets.');
    const unit = units.unit;
    const bar = [...BARS, ...training.setup.bars].find((b) => b.id === (training.setup.barFor[e.exercise.id] || defaultBarId(e.exercise, unit))) ?? BARS.find((b) => b.id === `olympic-${unit}`)!;
    const sets = warmupSets(fromKg(kg, unit), bar, training.setup.plates[unit] ?? DEFAULT_PLATES[unit]);
    if (!sets.length) return setHint('That weight is light enough to start straight away.');
    updateExercise(i, (x) => ({
      ...x,
      // Replace any warm-ups already there, keep the working sets.
      sets: [...sets.map((ws) => ({ weightKg: toKg(ws.weight, unit), reps: ws.reps, seconds: null, rpe: null, warmup: true, done: false })), ...x.sets.filter((st) => !st.warmup)],
    }));
    haptic.tap();
  };

  // The number pad: each key updates the set straight away (saved like any change).
  /** Scroll the box you're in above the pad. */
  const keepVisible = () => {
    const limit = winH - PAD_HEIGHT - insets.bottom - 64;
    if (tapY.current <= limit) return;
    scroller.current?.scrollTo({ y: scrollY.current + tapY.current - limit, animated: true });
    tapY.current = limit;
  };
  const openPad = (i: number, k: number, f: Field, pageY?: number) => {
    const set = w?.exercises[i]?.sets[k];
    if (!set) return setPad(null);
    if (pageY !== undefined) tapY.current = pageY;
    setPad({ i, k, f, text: fieldText(set, f, units), fresh: true });
    setTimeout(keepVisible, 0);
  };
  const padType = (text: string) => {
    if (!pad) return;
    setPad({ ...pad, text, fresh: false });
    updateSet(pad.i, pad.k, fieldPatch(pad.f, text, units));
  };
  const padKey = (key: PadKey) => {
    if (!pad) return;
    if ((key === '.' || key === ':') && key !== sepFor(pad.f)) return;
    let t = pad.fresh ? '' : pad.text;
    if (key === 'back') t = t.slice(0, -1);
    else if (key === '.' || key === ':') t = t.includes(key) ? t : `${t || '0'}${key}`;
    else if (t.length < 7) t = t === '0' ? key : t + key;
    padType(t);
  };
  const padStep = (dir: 1 | -1) => {
    if (!pad) return;
    const e = w!.exercises[pad.i]!;
    const base = pad.text || fieldHint(e, pad.k, pad.f, units);
    if (pad.f === 'minutes') {
      const secs = Math.max(0, (parseDuration(base) ?? 0) + dir * 60);
      return padType(secs ? durationText(secs) : '');
    }
    const v = Number(base.replace(',', '.')) || (pad.f === 'rpe' ? 7 : 0);
    let next = Math.max(0, Math.round((v + dir * stepFor(pad.f, units.unit)) * 100) / 100);
    if (pad.f === 'rpe') next = Math.min(10, Math.max(1, next));
    padType(String(next));
  };
  const padFields = pad ? fieldsFor(w!.exercises[pad.i]?.exercise.kind ?? 'weight') : [];
  const padLast = !!pad && padFields.indexOf(pad.f) === padFields.length - 1 && pad.k === (w!.exercises[pad.i]?.sets.length ?? 0) - 1;
  const padNext = () => {
    if (!pad) return;
    const at = padFields.indexOf(pad.f);
    if (at < padFields.length - 1) return openPad(pad.i, pad.k, padFields[at + 1]!);
    if (pad.k < (w!.exercises[pad.i]?.sets.length ?? 0) - 1) {
      tapY.current += 52; // about a row lower
      return openPad(pad.i, pad.k + 1, padFields[0]!);
    }
    setPad(null);
  };
  // On a computer, the keyboard types into the pad too.
  const padKeys = useRef({ padKey, padNext, close: () => setPad(null) });
  padKeys.current = { padKey, padNext, close: () => setPad(null) };
  const padOpen = !!pad;
  useEffect(() => {
    if (Platform.OS !== 'web' || !padOpen) return;
    const on = (ev: KeyboardEvent) => {
      const k = padKeys.current;
      if (/^[0-9.:]$/.test(ev.key)) k.padKey(ev.key as PadKey);
      else if (ev.key === ',') k.padKey('.');
      else if (ev.key === 'Backspace') k.padKey('back');
      else if (ev.key === 'Enter' || ev.key === 'Tab') k.padNext();
      else if (ev.key === 'Escape') k.close();
      else return;
      ev.preventDefault();
    };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [padOpen]);
  const padTitle = (() => {
    if (!pad) return '';
    const e = w!.exercises[pad.i];
    const set = e?.sets[pad.k];
    if (!e || !set) return '';
    const n = e.sets.slice(0, pad.k + 1).filter((x) => !x.warmup && !x.drop).length;
    const what = set.warmup ? 'Warm-up' : set.drop ? 'Drop set' : e.exercise.kind === 'cardio' ? `Bout ${pad.k + 1}` : `Set ${n}`;
    return `${e.exercise.name} · ${what} · ${fieldName(pad.f, units.unit)}`;
  })();

  const finish = async () => {
    const left = w!.exercises.flatMap((e) => e.sets).filter((s) => !s.done).length;
    if (left && !(await confirm('Finish workout?', `${left} unticked ${left === 1 ? 'set' : 'sets'} will be left out.`, 'Finish'))) return;
    setFinishing(true);
    try {
      await flush();
      const r = await finishWorkout(latest.current ?? w!);
      if (r.discarded) return router.back();
      setRestEnd(null);
      haptic.success();
      playSound('done');
      setSummary(r.summary!);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setFinishing(false);
    }
  };

  const discard = async () => {
    if (!(await confirm(w!.finishedAt ? 'Delete this workout?' : 'Discard this workout?', 'Its sets will be deleted. This can’t be undone.', 'Delete'))) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    void cancelRestAlert();
    writeCache(restKey(w!.id), null);
    workoutActivity(null);
    await discardWorkout(w!).catch(() => {});
    router.back();
  };

  // The set you're on: the first one not ticked yet. It gets the highlight.
  const current = (() => {
    if (!w || w.finishedAt) return null;
    for (let i = 0; i < w.exercises.length; i++) {
      const k = w.exercises[i]!.sets.findIndex((x) => !x.done);
      if (k >= 0) return { i, k };
    }
    return null;
  })();

  if (summary && w) return <FinishScreen w={latest.current ?? w} summary={summary} />;
  if (!w)
    return (
      <SafeAreaView style={s.screen}>
        {error ? <Text style={[s.error, { padding: space(4) }]}>{error}</Text> : <SkeletonCards count={3} style={{ padding: space(4) }} />}
      </SafeAreaView>
    );

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={s.head}>
          <View style={s.headSide}>
            <Pressable onPress={() => router.back()} style={s.back} accessibilityRole="button" accessibilityLabel="Back">
              <Ionicons name="chevron-back" size={26} color={color.iron} />
            </Pressable>
            {canSpeakSets && <View style={s.back} />}
          </View>
          <View style={{ alignItems: 'center' }}>
            <Text style={[type.small, { fontWeight: '700' }]} numberOfLines={1}>{w.name}</Text>
            <Text style={s.clock}>
              {waiting && !w.finishedAt ? 'Not started' : <Elapsed startedAt={w.startedAt} finishedAt={w.finishedAt} />}
            </Text>
            <Text style={[type.small, type.number]}>
              {setsDone} of {setsAll} sets
              {saveState === 'saving' ? ' · saving…' : saveState === 'error' ? ' · not saved' : ''}
            </Text>
          </View>
          {/* Bell sits top right (it used to float over the sets); otherwise an empty slot balances the back button. */}
          <View style={s.headSide}>
            {canSpeakSets && (
              <VoiceButton label="Log a set by voice" onHearing={(t, on) => setHeard(on ? t : null)} onDone={logSpoken} onError={(m) => { setHeard(null); showToast(m); }} />
            )}
            {w.finishedAt ? <View style={s.back} /> : <WorkoutBell workoutId={w.id} beforeAsk={flush} />}
          </View>
        </View>
        {heard !== null && <Text style={s.heard} accessibilityLiveRegion="polite">{heard || 'Listening… say “100 for 8” or “same again”'}</Text>}

        <View style={s.progress} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <View style={[s.progressFill, { width: `${setsAll ? (100 * setsDone) / setsAll : 0}%` }]} />
        </View>
        <ScrollView
          ref={scroller}
          keyboardDismissMode="on-drag"
          contentContainerStyle={[s.content, { paddingBottom: pad ? PAD_HEIGHT + insets.bottom + space(16) : space(24) + insets.bottom }]}
          keyboardShouldPersistTaps="handled"
          scrollEventThrottle={32}
          onScroll={(ev) => (scrollY.current = ev.nativeEvent.contentOffset.y)}
          // Dragging the list puts the pad away, the way a keyboard goes.
          onScrollBeginDrag={() => setPad(null)}
        >
          {error && <Text style={s.error}>{error}</Text>}
          {hint && <Text style={s.hint}>{hint}</Text>}
          {w.finishedAt && (
            <WhenCard
              key={`${w.date}${w.startedAt}${w.finishedAt}`}
              date={w.date}
              startedAt={w.startedAt}
              finishedAt={w.finishedAt}
              onChange={(t) => update((x) => ({ ...x, ...t }))}
            />
          )}
          {w.finishedAt && w.exercises.some((e) => e.sets.some((x) => !x.done)) && (
            <Text style={type.small}>Tick each set you did. Unticked sets don’t count toward your records or history.</Text>
          )}
          {!w.finishedAt && !skipWarmup && w.exercises.length > 0 && !w.exercises.some((e) => e.sets.some((x) => x.done)) && (
            <View style={s.warmup}>
              <View style={s.warmupHead}>
                <View style={s.badge}><Ionicons name="flame-outline" size={18} color={color.iron} /></View>
                <Text style={[type.title, { flex: 1 }]}>Warm up first?</Text>
                <Pressable onPress={() => setSkipWarmup(true)} style={s.footLink}>
                  <Text style={[s.addText, { color: color.ironSoft }]}>Not now</Text>
                </Pressable>
              </View>
              <Text style={type.small}>A few minutes of moving stretches for {trained(w).join(', ') || 'your whole body'}, with pictures and a timer.</Text>
              <Pressable onPress={() => router.push({ pathname: '/stretches', params: { kind: 'dynamic', muscles: trained(w).join(','), start: '1' } })} style={s.addSet}>
                <Ionicons name="play" size={16} color={color.iron} />
                <Text style={s.addSetText}>Start warm-up</Text>
              </Pressable>
            </View>
          )}
          {w.exercises.length === 0 && <Text style={[type.body, { textAlign: 'center', marginTop: space(6) }]}>Add your first exercise to get going.</Text>}

          {w.exercises.map((e, i) => (
            <ExerciseCard
              key={`${e.exercise.id}-${i}`}
              e={e}
              units={units}
              current={current?.i === i ? current.k : null}
              menuOpen={menu === i}
              canMoveUp={i > 0}
              onMenu={() => setMenu(menu === i ? null : i)}
              onSet={(k, patch) => updateSet(i, k, patch)}
              active={pad && pad.i === i ? { k: pad.k, f: pad.f, text: pad.text } : null}
              onCell={(k, f, pageY) => openPad(i, k, f, pageY)}
              onToggle={(k) => {
                setPad(null);
                toggleDone(i, k);
              }}
              onAddSet={() => updateExercise(i, (x) => ({ ...x, sets: [...x.sets, { ...(x.sets.at(-1) ?? blankSet()), done: false, warmup: false }] }))}
              onRemoveSet={() => updateExercise(i, (x) => ({ ...x, sets: x.sets.slice(0, -1) }))}
              onDeleteSet={(k) => updateExercise(i, (x) => ({ ...x, sets: x.sets.filter((_, j) => j !== k) }))}
              onCopySet={(k) => updateExercise(i, (x) => ({ ...x, sets: [...x.sets.slice(0, k + 1), { ...x.sets[k]!, done: false }, ...x.sets.slice(k + 1)] }))}
              perSide={perSide.has(e.exercise.id)}
              onPerSide={() => void togglePerSide(e.exercise.id)}
              onPlates={() => setPlatesFor(i)}
              onWarmupSets={() => addWarmups(i)}
              onRest={(by) => updateExercise(i, (x) => ({ ...x, restSeconds: Math.min(900, Math.max(0, x.restSeconds + by)) }))}
              onMove={(by) => {
                setMenu(null);
                move(i, by);
              }}
              onRemove={() => {
                setMenu(null);
                update((w) => ({ ...w, exercises: tidy(w.exercises.filter((_, j) => j !== i)) }));
              }}
              onHowTo={() => {
                setMenu(null);
                setHowToFor(e.exercise);
              }}
              onSwap={() => {
                setMenu(null);
                setSwapSheet(i);
              }}
              onFormCheck={() => {
                setMenu(null);
                setFormFor(i);
              }}
              onHideTips={async () => {
                // Pain notes keep showing; the rest stop for this exercise, everywhere.
                updateExercise(i, (x) => ({ ...x, tips: x.tips?.filter((t) => t.kind === 'pain') }));
                await training.save((t) => ({ ...t, hiddenTips: [...new Set([...t.hiddenTips, e.exercise.id])] })).catch(() => {});
              }}
              onPain={(pain, painNote) => updateExercise(i, (x) => ({ ...x, pain, painNote }))}
              group={(() => {
                const run = supersetRun(w.exercises.map((x) => x.superset ?? null), i);
                return run.length > 1 ? { letter: supersetLetter(e.superset ?? 1), at: run.indexOf(i) + 1, of: run.length } : null;
              })()}
              canLinkNext={i < w.exercises.length - 1}
              onLinkNext={() => linkNext(i)}
              onLeaveGroup={() => unlink(i)}
            />
          ))}

          <Pressable onPress={() => setPicker(true)} style={s.addExercise} accessibilityRole="button">
            <Ionicons name="add" size={20} color={color.iron} />
            <Text style={s.addText}>Add exercise</Text>
          </Pressable>
          <Pressable onPress={discard} style={{ alignSelf: 'center', padding: space(4) }}>
            <Text style={[s.link, { color: color.over }]}>{w.finishedAt ? 'Delete workout' : 'Discard workout'}</Text>
          </Pressable>
        </ScrollView>

        {/* Finish sits where a thumb reaches it; while you rest, the rest timer takes its place. */}
        {!w.finishedAt && restLeft === null && !pad && (
          <View style={[s.finishBar, { bottom: space(3) + insets.bottom }]}>
            {waiting ? (
              <Pressable onPress={begin} style={s.finish} accessibilityRole="button" accessibilityHint="Starts the workout clock">
                <Text style={s.finishText}>Start workout</Text>
              </Pressable>
            ) : (
              <Pressable onPress={finish} disabled={finishing} style={[s.finish, finishing && { opacity: 0.5 }]} accessibilityRole="button" accessibilityState={{ busy: finishing, disabled: finishing }}>
                <Text style={s.finishText}>{finishing ? 'Finishing…' : 'Finish workout'}</Text>
              </Pressable>
            )}
          </View>
        )}
        {restLeft !== null && !pad && (
          <View style={[s.rest, { bottom: space(3) + insets.bottom }, restLeft === 0 && { backgroundColor: color.accent }]}>
            <View style={[s.restFill, { width: `${restTotal ? (100 * restLeft) / restTotal : 0}%` }]} />
            <View style={{ flexDirection: 'row', alignItems: 'center' }}>
              <View style={{ flex: 1 }}>
                <Text style={s.restLabel}>{restLeft === 0 ? 'Rest over' : 'Rest'}</Text>
                <Text style={s.restText}>{restLeft === 0 ? 'Next set!' : formatDuration(restLeft)}</Text>
                {restNext.current && <Text style={s.restLabel} numberOfLines={1}>Next: {restNext.current}</Text>}
              </View>
              {hrFresh && (
                <Text style={[s.hr, hrFresh.bpm <= recoveredBpm && { backgroundColor: color.iron }]} accessibilityLabel={`Heart rate ${Math.round(hrFresh.bpm)}${hrFresh.bpm <= recoveredBpm ? ', recovered' : ''}`}>
                  ♥ {Math.round(hrFresh.bpm)}
                </Text>
              )}
            </View>
            {restLeft > 0 && (
              <View style={s.restButtons}>
                <Pressable style={s.restTap} onPress={() => setRestEnd((t) => (t ? t - 15000 : t))} hitSlop={8} accessibilityLabel="15 seconds less rest"><Text style={s.restButton}>−15s</Text></Pressable>
                <Pressable style={s.restTap} onPress={() => { setRestEnd((t) => (t ? t + 15000 : t)); setRestTotal((t) => t + 15); }} hitSlop={8} accessibilityLabel="15 seconds more rest"><Text style={s.restButton}>+15s</Text></Pressable>
                <Pressable style={s.restTap} onPress={() => setRestEnd(null)} hitSlop={8} accessibilityLabel="Skip rest"><Text style={s.restButton}>Skip</Text></Pressable>
              </View>
            )}
          </View>
        )}
        {pad && (
          <SetPad
            title={padTitle}
            sep={sepFor(pad.f)}
            step={String(stepFor(pad.f, units.unit))}
            onKey={padKey}
            onStep={padStep}
            onNext={padNext}
            onDone={() => setPad(null)}
            last={padLast}
            extra={restLeft ? <Text style={s.padRest}>Rest {formatDuration(restLeft)}</Text> : null}
          />
        )}
        <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: color.accent, opacity: flash.interpolate({ inputRange: [0, 1], outputRange: [0, 0.55] }) }]} />
      </KeyboardAvoidingView>
      <HowToSheet exercise={howToFor} onClose={() => setHowToFor(null)} />
      <PlateCalculator
        visible={platesFor !== null}
        unit={units.unit}
        exercise={platesFor !== null ? (w.exercises[platesFor]?.exercise ?? null) : null}
        weightKg={platesFor !== null && w.exercises[platesFor] ? nextWorkingWeight(w.exercises[platesFor]!) : null}
        onClose={() => setPlatesFor(null)}
        onUse={(kg) => {
          const i = platesFor;
          if (i === null) return;
          updateExercise(i, (x) => {
            const k = x.sets.findIndex((st) => !st.done && !st.warmup && !st.drop);
            return k < 0 ? x : { ...x, sets: x.sets.map((st, j) => (j === k ? { ...st, weightKg: kg } : st)) };
          });
        }}
      />
      <FormCheck
        exercise={formFor !== null ? (w.exercises[formFor]?.exercise.name ?? null) : null}
        onClose={() => setFormFor(null)}
        onResult={(r) => {
          // Fill the reps into the next set that isn't ticked yet (you still tick it yourself).
          const i = formFor;
          if (i === null || !r.reps) return;
          updateExercise(i, (x) => {
            const k = x.sets.findIndex((st) => !st.done && !st.warmup && !st.drop);
            if (k < 0) return x;
            return { ...x, sets: x.sets.map((st, j) => (j === k ? { ...st, reps: r.reps } : st)) };
          });
          showToast(`Form check: ${r.summary[0] ?? `${r.reps} reps`}`);
        }}
      />
      <SwapSheet
        target={swapSheet !== null ? (w.exercises[swapSheet]?.exercise ?? null) : null}
        onPick={(ex) => {
          const i = swapSheet!;
          setSwapSheet(null);
          void swapAt(i, ex);
        }}
        onPickAny={() => {
          setSwapIndex(swapSheet);
          setSwapSheet(null);
          setPicker(true);
        }}
        onClose={() => setSwapSheet(null)}
      />
      <ExercisePicker
        visible={picker}
        title={swapIndex !== null ? 'Swap for…' : 'Add exercise'}
        initialMuscle={swapIndex !== null ? (w.exercises[swapIndex]?.exercise.muscle ?? null) : null}
        onPick={addExercise}
        onClose={() => {
          setPicker(false);
          setSwapIndex(null);
        }}
      />
    </SafeAreaView>
  );
}

type Units = ReturnType<typeof useUnit>;

function ExerciseCard(props: {
  e: WorkoutExercise;
  units: Units;
  /** the set you're on, when it's on this card */
  current: number | null;
  menuOpen: boolean;
  canMoveUp: boolean;
  onMenu: () => void;
  onSet: (k: number, patch: Partial<SetEntry>) => void;
  /** the box the number pad is in, on this card */
  active: { k: number; f: Field; text: string } | null;
  onCell: (k: number, f: Field, pageY: number) => void;
  onToggle: (k: number) => void;
  onAddSet: () => void;
  onRemoveSet: () => void;
  onDeleteSet: (k: number) => void;
  onCopySet: (k: number) => void;
  perSide: boolean;
  onPerSide: () => void;
  onPlates: () => void;
  onWarmupSets: () => void;
  onRest: (by: number) => void;
  onMove: (by: number) => void;
  onRemove: () => void;
  onSwap: () => void;
  onFormCheck: () => void;
  onHowTo: () => void;
  onHideTips: () => void;
  onPain: (pain: boolean, note: string | null) => void;
  /** in a superset or circuit: its letter, and where this exercise is in it */
  group: { letter: string; at: number; of: number } | null;
  canLinkNext: boolean;
  onLinkNext: () => void;
  onLeaveGroup: () => void;
}) {
  /** "Got it" hides the tips for this session only */
  const [tipsDismissed, setTipsDismissed] = useState(false);
  const { e, units } = props;
  const kind = e.exercise.kind;
  const target = e.repMin ? (e.repMin === e.repMax ? `${e.repMin}` : `${e.repMin}–${e.repMax}`) : null;
  const group = props.group;
  return (
    <View style={[s.card, group && s.grouped, group && group.at > 1 && s.groupedNext]}>
      {group && (
        <View style={s.groupTag} accessibilityLabel={`${group.of > 2 ? 'Circuit' : 'Superset'} ${group.letter}, exercise ${group.at} of ${group.of}. Straight on to the next, rest after the last.`}>
          <Ionicons name={group.at < group.of ? 'arrow-down' : 'refresh'} size={13} color={color.chalk} />
          <Text style={s.groupTagText}>
            {group.of > 2 ? 'Circuit' : 'Superset'} {group.letter} · {group.at} of {group.of}
            {group.at < group.of ? ' · then straight on' : ' · then rest'}
          </Text>
        </View>
      )}
      <View style={s.cardHead}>
        {/* The movement at a glance; tap for how to do it. */}
        <Pressable onPress={e.exercise.howTo ? props.onHowTo : () => router.push({ pathname: '/exercise', params: { id: e.exercise.id } })} accessibilityLabel={`How to do ${e.exercise.name}`}>
          <Thumb e={e.exercise} size={48} />
        </Pressable>
        <Pressable style={{ flex: 1 }} onPress={() => router.push({ pathname: '/exercise', params: { id: e.exercise.id } })}>
          <Text style={type.heading}>
            {e.exercise.name}
            {e.sets.length > 0 && e.sets.every((x) => x.done) ? <Text style={{ color: color.ironSoft }}>  ✓</Text> : null}
          </Text>
          <Text style={type.small}>
            {e.targetSets && target && kind !== 'time' && kind !== 'cardio' ? `${e.targetSets} × ${target} reps · ` : ''}
            {kind === 'cardio' ? 'time and distance' : `rest ${formatDuration(e.restSeconds)}`}
          </Text>
        </Pressable>
        {e.exercise.howTo && (
          <Pressable onPress={props.onHowTo} hitSlop={10} style={s.howToButton} accessibilityLabel={`How to do ${e.exercise.name}`}>
            <Ionicons name="help-circle-outline" size={24} color={color.accent} />
          </Pressable>
        )}
        <Pressable onPress={props.onMenu} hitSlop={10} accessibilityLabel={`Options for ${e.exercise.name}`}>
          <Text style={s.dots}>⋯</Text>
        </Pressable>
      </View>
      <ExerciseMenu
        visible={props.menuOpen}
        name={e.exercise.name}
        restSeconds={e.restSeconds}
        onClose={props.onMenu}
        onRest={props.onRest}
        howTo={e.exercise.howTo ? props.onHowTo : undefined}
        formCheck={props.onFormCheck}
        swap={props.onSwap}
        linkNext={props.canLinkNext ? props.onLinkNext : undefined}
        leaveGroup={group ? { label: `Leave the ${group.of > 2 ? 'circuit' : 'superset'}`, run: props.onLeaveGroup } : undefined}
        perSide={kind === 'weight' || kind === 'bodyweight' ? { on: props.perSide, run: props.onPerSide } : undefined}
        moveUp={props.canMoveUp ? () => props.onMove(-1) : undefined}
        moveDown={props.canLinkNext ? () => props.onMove(1) : undefined}
        pain={{ on: Boolean(e.pain), run: () => props.onPain(!e.pain, e.pain ? null : e.painNote ?? null) }}
        remove={props.onRemove}
      />
      {e.pain && (
        <View style={s.pain}>
          <Text style={[type.small, { color: color.over, fontWeight: '700' }]}>Pain flagged. Stop or go lighter; it’ll be shown next time.</Text>
          <PainNote value={e.painNote ?? ''} onSave={(note) => props.onPain(true, note || null)} />
        </View>
      )}
      {!tipsDismissed && e.tips?.map((t) => (
        <Text key={t.kind} style={[s.tip, t.kind === 'pain' && { color: color.over }]}>
          {t.kind === 'checkup' ? '🩺 ' : t.kind === 'pain' ? '⚠ ' : t.kind === 'stalled' ? '📉 ' : '💡 '}
          {t.text}
        </Text>
      ))}
      {!tipsDismissed && Boolean(e.tips?.length) && (
        <View style={s.tipActions}>
          {e.tips!.some((t) => t.kind === 'stalled' || t.kind === 'pain') && (
            <Pressable onPress={props.onSwap} style={s.tipButton}><Text style={s.tipButtonText}>See swaps</Text></Pressable>
          )}
          <Pressable onPress={() => setTipsDismissed(true)} style={s.tipButton}><Text style={s.tipButtonText}>Got it</Text></Pressable>
          {e.tips!.some((t) => t.kind !== 'pain') && (
            <Pressable onPress={props.onHideTips} style={s.tipButton}><Text style={[s.tipButtonText, { color: color.ironSoft }]}>Hide tips for this exercise</Text></Pressable>
          )}
        </View>
      )}

      <View style={s.setHead}>
        <Text style={[s.colSet, s.th]}>Set</Text>
        <Text style={[s.colPrev, s.th]}>Last time</Text>
        {kind === 'time' ? (
          <Text style={[s.colWide, s.th]}>Seconds</Text>
        ) : kind === 'cardio' ? (
          <>
            <Text style={[s.colNum, s.th]}>Minutes</Text>
            <Text style={[s.colNum, s.th]}>{units.unit === 'lb' ? 'Miles' : 'Km'}</Text>
          </>
        ) : (
          <>
            <Text style={[s.colNum, s.th]}>{kind === 'bodyweight' ? `+${units.unit}` : units.unit}</Text>
            <Text style={[s.colNum, s.th]}>{props.perSide ? 'Reps/side' : 'Reps'}</Text>
            <Text style={[s.colRpe, s.th]}>RPE</Text>
          </>
        )}
        <Text style={[s.colDone, s.th]}>✓</Text>
      </View>

      {e.sets.map((set, k) => {
        const prev = e.previous[k];
        const prevText = !prev
          ? '—'
          : kind === 'time'
            ? `${prev.seconds ?? 0} s`
            : kind === 'cardio'
              ? `${durationText(prev.seconds ?? 0)} min${prev.distanceM ? ` · ${distanceText(prev.distanceM, units.unit)}` : ''}`
            : `${prev.weightKg ? `${units.show(prev.weightKg)} × ` : ''}${prev.reps ?? 0}`;
        // Working sets are numbered; warm-ups show W and drop sets D.
        const n = e.sets.slice(0, k + 1).filter((x) => !x.warmup && !x.drop).length;
        const label = set.warmup ? 'W' : set.drop ? 'D' : String(n);
        const what = set.warmup ? 'Warm-up set' : set.drop ? 'Drop set' : `Set ${n}`;
        const then = nextSetKind(set, k === 0);
        const thenWhat = then.warmup ? 'a warm-up' : then.drop ? 'a drop set' : 'a working set';
        return (
          <SwipeRow
            key={k}
            left={{ label: 'Copy', icon: 'copy-outline', tint: color.accent, run: () => props.onCopySet(k) }}
            right={{ label: 'Delete', icon: 'trash-outline', tint: color.over, run: () => props.onDeleteSet(k) }}
          >
            <View style={[s.setRow, props.current === k && s.setCurrent]}>
              <Pressable style={s.colSet} onPress={() => { haptic.tap(); props.onSet(k, then); }} accessibilityLabel={`${what}. Tap to make it ${thenWhat}`}>
                <Text style={[s.setNo, set.done && { color: color.ironSoft }, set.warmup && { color: color.ironSoft }, set.drop && { color: color.over }]}>{label}</Text>
              </Pressable>
              <Text style={[s.colPrev, type.small, type.number]} numberOfLines={1}>{prevText}</Text>
              {fieldsFor(kind).map((f) => {
                const on = props.active?.k === k && props.active.f === f;
                const text = on ? props.active!.text : fieldText(set, f, units);
                return (
                  <Pressable
                    key={f}
                    onPress={(ev) => props.onCell(k, f, ev.nativeEvent.pageY)}
                    style={[s.cell, f === 'rpe' ? s.colRpe : f === 'seconds' ? s.colWide : s.colNum, props.current === k && { backgroundColor: color.card }, on && s.cellOn]}
                    accessibilityRole="button"
                    accessibilityLabel={`${what} ${fieldName(f, units.unit)}${text ? `, ${text}` : ''}`}
                    accessibilityHint="Opens the number pad"
                  >
                    <Text style={[s.cellText, set.done && { color: color.ironSoft }, !text && { color: color.placeholder }]} numberOfLines={1} adjustsFontSizeToFit>
                      {text || fieldHint(e, k, f, units)}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable onPress={() => props.onToggle(k)} style={[s.colDone, s.check, props.current === k && s.checkNext, set.done && s.checkOn]} accessibilityRole="checkbox" accessibilityState={{ checked: set.done }} accessibilityLabel={`Set ${k + 1} done`}>
                <Check on={Boolean(set.done)} tint={color.card} offTint={color.ironSoft} size={22} />
              </Pressable>
            </View>
          </SwipeRow>
        );
      })}
      {(() => {
        // A big jump over last time's top set gets a heads-up (once per card).
        const top = e.sets.find((x) => !x.warmup && x.weightKg !== null && bigJump(x.weightKg, e.previous, units.unit));
        const msg = top ? bigJump(top.weightKg, e.previous, units.unit) : null;
        return msg ? <Text style={s.tip}>💡 {msg}</Text> : null;
      })()}

      {kind === 'cardio' && <CardioSummary e={e} unit={units.unit} />}
      <View style={s.cardFoot}>
        <Pressable onPress={props.onAddSet} style={s.addSet}>
          <Ionicons name="add" size={18} color={color.iron} />
          <Text style={s.addSetText}>{kind === 'cardio' ? 'Add a bout' : 'Add set'}</Text>
        </Pressable>
        <View style={{ flex: 1 }} />
        {e.exercise.kind !== 'cardio' && (
          <Pressable onPress={props.onWarmupSets} style={s.footLink} accessibilityLabel={`Add warm-up sets for ${e.exercise.name}`}><Text style={s.addText}>Warm-ups</Text></Pressable>
        )}
        {e.exercise.kind === 'weight' && usesPlates(e.exercise) && (
          <Pressable onPress={props.onPlates} style={s.footLink} accessibilityLabel={`What to load on the bar for ${e.exercise.name}`}><Text style={s.addText}>Plates</Text></Pressable>
        )}
        {e.sets.length > 0 && (
          <Pressable onPress={props.onRemoveSet} style={s.footIcon} accessibilityLabel={`Remove the last set of ${e.exercise.name}`}><Ionicons name="remove-circle-outline" size={24} color={color.ironSoft} /></Pressable>
        )}
      </View>
    </View>
  );
}

/** Time, distance, pace and a rough calorie estimate for a cardio card. */
function CardioSummary({ e, unit }: { e: WorkoutExercise; unit: 'lb' | 'kg' }) {
  const [weightKg, setWeightKg] = useState<number | null>(null);
  useEffect(() => {
    cachedGet<{ weighIns: { trendKg: number }[] }>(`/api/progress?today=${new Date().toISOString().slice(0, 10)}`).then((p) => setWeightKg(p.weighIns.at(-1)?.trendKg ?? null), () => {});
  }, []);
  const done = e.sets.filter((x) => x.done && x.seconds);
  if (!done.length) return null;
  const seconds = done.reduce((n, x) => n + (x.seconds ?? 0), 0);
  const metres = done.reduce((n, x) => n + (x.distanceM ?? 0), 0);
  const pace = paceText(seconds, metres || null, unit);
  const kcal = cardioKcal(e.exercise.name, seconds, weightKg, metres || null);
  return (
    <Text style={[type.small, { marginTop: space(1) }]}>
      {durationText(seconds)} min{metres ? ` · ${distanceText(metres, unit)}` : ''}{pace ? ` · ${pace}` : ''} · about {kcal} kcal{weightKg ? '' : ' (log your weight for a better estimate)'}
    </Text>
  );
}

/** A short note on where it hurt; saved when you leave the box. */
function PainNote({ value, onSave }: { value: string; onSave: (note: string) => void }) {
  const [text, setText] = useState(value);
  return (
    <TextInput
      value={text}
      onChangeText={setText}
      onBlur={() => text.trim() !== value && onSave(text.trim())}
      placeholder="Where, and what it felt like (optional)"
      placeholderTextColor={color.placeholder}
      accessibilityLabel="Pain note"
      style={s.painInput}
      maxLength={300}
    />
  );
}


/** The muscles a workout works, main ones first. */
const trained = (w: Workout) => [...new Set(w.exercises.map((e) => e.exercise.muscle))].filter((m) => m !== 'full body').slice(0, 5);


const s = StyleSheet.create({
  warmup: { gap: space(3), backgroundColor: color.card, borderRadius: radius.card, padding: space(4) },
  warmupHead: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
  badge: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: color.raised, alignItems: 'center', justifyContent: 'center' },
  clock: { fontSize: textSize.title, fontWeight: '800', color: color.iron, fontVariant: ['tabular-nums'], textAlign: 'center' },
  progress: { height: 3, backgroundColor: color.track, marginHorizontal: space(4), borderRadius: radius.pill, overflow: 'hidden' },
  progressFill: { height: 3, backgroundColor: color.iron, borderRadius: radius.pill },
  coolDown: { flexDirection: 'row', alignItems: 'center', gap: space(2), backgroundColor: color.card, borderRadius: radius.card, padding: space(4) },
  howToButton: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center', marginRight: space(1) },
  tipActions: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2) },
  tipButton: { minHeight: 36, justifyContent: 'center', paddingHorizontal: space(3), borderRadius: radius.card, borderWidth: 1, borderColor: color.line },
  tipButtonText: { color: color.accent, fontWeight: '700', fontSize: textSize.control },
  screen: { flex: 1, backgroundColor: color.chalk },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: space(2), paddingVertical: space(2), gap: space(2) },
  content: { padding: space(3), paddingBottom: space(24), gap: space(3), maxWidth: 640, width: '100%', alignSelf: 'center' },
  link: { color: color.accent, fontWeight: '700', fontSize: textSize.body },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  // It floats over the list, so it takes the Float shadow (DESIGN.md: only floaters cast shadows).
  finishBar: { position: 'absolute', left: space(3), right: space(3), bottom: space(3), maxWidth: 616, alignSelf: 'center', borderRadius: radius.row, shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 6 },
  finish: buttons.filled,
  finishText: buttons.filledText,
  error: { ...type.body, color: color.over },
  hint: { ...type.small, color: color.over, textAlign: 'center' },
  heard: { ...type.small, textAlign: 'center', paddingHorizontal: space(4), paddingBottom: space(2) },
  headSide: { flexDirection: 'row', alignItems: 'center' },
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(1) },
  grouped: { borderLeftWidth: 4, borderLeftColor: color.iron },
  groupedNext: { marginTop: -space(2), borderTopLeftRadius: 4, borderTopRightRadius: 4 },
  groupTag: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', backgroundColor: color.iron, borderRadius: radius.pill, paddingHorizontal: space(2), paddingVertical: 2, marginBottom: space(1) },
  groupTagText: { color: color.chalk, fontSize: textSize.small, fontWeight: '700' },
  cardHead: { flexDirection: 'row', alignItems: 'flex-start', gap: space(2), marginBottom: space(1) },
  dots: { fontSize: textSize.stat, color: color.ironSoft, paddingHorizontal: space(1), lineHeight: 26 },
  setHead: { flexDirection: 'row', alignItems: 'center', gap: space(1), paddingVertical: space(1) },
  th: { ...type.small, fontSize: textSize.caption, fontWeight: '700', textAlign: 'center' },
  setRow: { flexDirection: 'row', alignItems: 'center', gap: space(1), paddingVertical: 4, paddingHorizontal: 4, marginHorizontal: -4, borderRadius: radius.row },
  // The set you're on sits on a raised band; done sets go quiet (done is iron, never green).
  setCurrent: { backgroundColor: color.raised },
  colSet: { width: 30, alignItems: 'center' },
  colPrev: { flex: 1.3, textAlign: 'center' },
  colNum: { flex: 1 },
  colRpe: { width: 44 },
  colWide: { flex: 2 },
  colDone: { width: 40 },
  setNo: { ...type.body, fontWeight: '700' },
  cell: { backgroundColor: color.chalk, borderRadius: radius.input, minHeight: 44, justifyContent: 'center', paddingHorizontal: 2, minWidth: 0, borderWidth: 2, borderColor: 'transparent' },
  cellOn: { borderColor: color.accent },
  cellText: { ...type.body, ...type.number, textAlign: 'center' },
  padRest: { ...type.number, fontWeight: '800', color: color.iron },
  check: { height: 44, borderRadius: radius.input, borderWidth: 1, borderColor: color.line, alignItems: 'center', justifyContent: 'center', backgroundColor: color.card },
  checkNext: { borderWidth: 2, borderColor: color.iron },
  checkOn: { backgroundColor: color.iron, borderColor: color.iron },
  tip: { ...type.small, color: color.warnText, backgroundColor: color.warnBg, borderRadius: radius.input, padding: space(2), marginBottom: space(1) },
  pain: { backgroundColor: color.dangerBg, borderRadius: radius.input, padding: space(2), gap: space(1), marginBottom: space(1) },
  painInput: { ...type.small, backgroundColor: color.card, borderRadius: 6, padding: space(2) },
  cardFoot: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingTop: space(2) },
  addSet: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: space(4), borderRadius: radius.pill, backgroundColor: color.raised },
  addSetText: { color: color.iron, fontWeight: '700', fontSize: textSize.control },
  footLink: { minHeight: 44, justifyContent: 'center' },
  footIcon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  addText: { color: color.iron, fontWeight: '700', fontSize: textSize.body },
  addExercise: { flexDirection: 'row', gap: space(2), alignSelf: 'center', alignItems: 'center', backgroundColor: color.card, borderRadius: radius.pill, paddingHorizontal: space(5), minHeight: 48 },
  rest: { position: 'absolute', left: space(3), right: space(3), bottom: space(3), backgroundColor: color.iron, borderRadius: radius.card, padding: space(4), overflow: 'hidden', maxWidth: 616, alignSelf: 'center' },
  restFill: { position: 'absolute', left: 0, top: 0, bottom: 0, backgroundColor: color.restFill },
  hr: { color: color.onAccent, fontWeight: '800', backgroundColor: color.over, borderRadius: radius.input, overflow: 'hidden', paddingHorizontal: space(2), paddingVertical: 2 },
  restLabel: { color: color.chalk, opacity: 0.75, fontWeight: '600', fontSize: textSize.small },
  restText: { color: color.chalk, fontWeight: '800', fontSize: textSize.large, letterSpacing: -1, fontVariant: ['tabular-nums'] },
  restButtons: { flexDirection: 'row', gap: space(2), marginTop: space(3) },
  restButton: { color: color.chalk, fontWeight: '700', fontSize: textSize.control },
  restTap: { flex: 1, minHeight: 44, justifyContent: 'center', alignItems: 'center', borderRadius: radius.pill, borderWidth: 1, borderColor: color.restFill },
  stats: { flexDirection: 'row', backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(3) },
  button: { ...buttons.filled },
  buttonText: { ...buttons.filledText },
});
