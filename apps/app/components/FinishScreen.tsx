import { useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Pressable } from './Tap';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { todayLocal, volumeComparison, weekStart, type PersonalRecord, type Program, type Workout, type WorkoutSummary } from '@forkbell/shared';
import type { FinishSummary } from '../lib/actions';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDuration, useUnit } from '../lib/units';
import { BellAvatar } from './BellAvatar';
import { Confetti } from './Confetti';
import { color, radius, space, type, textSize } from '../lib/theme';
import { buttons } from '../lib/buttons';

const RECORD_NAMES: Record<PersonalRecord['kind'], string> = {
  weight: 'Heaviest weight',
  e1rm: 'Best estimated 1-rep max',
  reps: 'Most reps',
  volume: 'Best set (weight × reps)',
  time: 'Longest time',
};
const CHEERS = {
  buddy: ['That’s a wrap. Nice work!', 'Done and dusted. Proud of you.', 'Another one in the books!'],
  coach: ['Session complete. Good work.', 'Done. Recover well.', 'Logged. On to the next one.'],
  hype: ['LET’S GO! Workout crushed!', 'You showed up and delivered!', 'Beast mode: complete!'],
  calm: ['Well done. Take a breath.', 'Nicely done. Time to recover.', 'Good session. Rest well.'],
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * After Finish: congratulations from Bell, the numbers, any new records, the
 * muscles you worked, how it compares with last time, your week so far, what's
 * next, and a guided cool-down for what you trained.
 */
export function FinishScreen({ w, summary }: { w: Workout; summary: FinishSummary }) {
  const units = useUnit();
  const { me } = useAuth();
  const [last, setLast] = useState<WorkoutSummary | null>(null);
  const [weekCount, setWeekCount] = useState<number | null>(null);
  const [goal, setGoal] = useState<number | null>(null);
  const [nextUp, setNextUp] = useState<string | null>(null);
  const style = me?.preferences.bell?.style ?? 'buddy';
  const cheer = useMemo(() => CHEERS[style][Math.floor(Math.random() * 3)]!, [style]);

  const done = w.exercises.map((e) => ({ ...e, sets: e.sets.filter((s) => s.done && !s.warmup) })).filter((e) => e.sets.length);
  const reps = done.reduce((t, e) => t + e.sets.reduce((u, s) => u + (s.reps ?? 0), 0), 0);
  const muscles = Object.entries(done.reduce<Record<string, number>>((m, e) => ({ ...m, [e.exercise.muscle]: (m[e.exercise.muscle] ?? 0) + e.sets.length }), {})).sort((a, b) => b[1] - a[1]);
  const coolMuscles = muscles.map(([m]) => m).filter((m) => m !== 'full body').slice(0, 5);

  useEffect(() => {
    // The same workout last time, your week so far, and what's next in your program.
    api<{ workouts: WorkoutSummary[] }>('/api/workouts?limit=30').then(
      (r) => {
        const finished = r.workouts.filter((x) => x.finishedAt && x.id !== w.id);
        // Only compare like with like: the same routine by name (not the generic "Workout").
        setLast(w.name !== 'Workout' ? (finished.find((x) => x.name === w.name) ?? null) : null);
        const start = weekStart(todayLocal());
        setWeekCount(r.workouts.filter((x) => x.finishedAt && x.date >= start).length);
      },
      () => {},
    );
    api<{ goal: { weeklyWorkoutGoal: number } }>(`/api/progress?today=${todayLocal()}`).then((p) => setGoal(p.goal.weeklyWorkoutGoal), () => {});
    api<{ programs: Program[] }>('/api/programs').then(
      (r) => {
        const p = r.programs.find((x) => x.active);
        setNextUp(p?.routines.find((x) => x.id === p.nextRoutineId)?.name ?? null);
      },
      () => {},
    );
  }, [w.id, w.name]);

  const recordValue = (r: PersonalRecord) =>
    r.kind === 'reps' ? `${r.value} reps` : r.kind === 'time' ? `${r.value} s` : r.kind === 'volume' ? `${units.show(r.weightKg)} × ${r.reps}` : r.kind === 'e1rm' ? `about ${units.roundLabel(r.value)}` : units.label(r.value);
  const diff = last ? summary.volumeKg - last.volumeKg : null;
  // Volume reads better as a whole number with separators: 11,574 lb.
  const vol = (kg: number) => `${Math.round(units.unit === 'lb' ? kg / 0.45359237 : kg).toLocaleString()} ${units.unit}`;
  const comparison = volumeComparison(summary.volumeKg);

  const weekLine = weekCount === null ? null : goal ? `${weekCount} of ${goal} workouts this week${weekCount >= goal ? '. Weekly goal done!' : `, ${goal - weekCount} to go`}` : `${weekCount} workouts this week`;

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView contentContainerStyle={s.content}>
        <View style={{ position: 'absolute', left: 0, right: 0, top: 0 }} pointerEvents="none"><Confetti /></View>
        <View style={s.hero}>
          <BellAvatar size={72} />
          <Text style={[type.pageTitle, { textAlign: 'center' }]}>{cheer}</Text>
          <Text style={[type.small, { textAlign: 'center' }]}>{w.name} is saved.</Text>
        </View>

        <View style={s.card}>
          <View style={s.split}>
            <Stat label="Time" value={formatDuration(summary.durationSeconds)} />
            <View style={s.vline} />
            <Stat label="Sets" value={String(summary.sets)} />
            <View style={s.vline} />
            <Stat label="Reps" value={String(reps)} />
          </View>
          <View style={s.hline} />
          <View style={{ alignItems: 'center', gap: 2 }}>
            <Text style={[s.big, type.number]} numberOfLines={1} adjustsFontSizeToFit>{vol(summary.volumeKg)}</Text>
            <Text style={type.small}>{comparison ?? 'Total lifted'}</Text>
          </View>
        </View>

        {summary.records.length > 0 && (
          <View style={s.card}>
            <View style={s.head}>
              <View style={s.badge}><Ionicons name="trophy-outline" size={18} color={color.iron} /></View>
              <Text style={type.title}>{summary.records.length === 1 ? 'New personal record' : `${summary.records.length} new personal records`}</Text>
            </View>
            {summary.records.map((r, i) => (
              <View key={i} style={s.row}>
                {i > 0 && <View style={[s.rowLine, { marginBottom: space(3) }]} />}
                <Text style={[type.body, { fontWeight: '700' }]}>{r.exerciseName}</Text>
                <Text style={type.small}>{RECORD_NAMES[r.kind]}: {recordValue(r)}</Text>
              </View>
            ))}
          </View>
        )}
        {summary.offline && <Text style={[type.small, { textAlign: 'center' }]}>Saved on this phone. Records are checked once it syncs.</Text>}

        <View style={s.card}>
          <Line icon={diff !== null && diff < 0 ? 'trending-down' : 'trending-up'}>
            {last
              ? `${diff! >= 0 ? `${vol(diff!)} more` : `${vol(-diff!)} less`} than your last ${w.name} (${last.date.slice(5).replace('-', '/')}).${diff! > 0 ? ' Progress!' : ' Some days are lighter; that’s training.'}`
              : w.name === 'Workout' ? 'Start from a program routine and Forkbell compares each session with the last.' : `Your first ${w.name}. This is the one to beat next time.`}
          </Line>
          {weekLine && <><View style={s.rowLine} /><Line icon="calendar-outline">{weekLine}</Line></>}
          {nextUp && <><View style={s.rowLine} /><Line icon="arrow-forward">Next up: <Text style={{ fontWeight: '700' }}>{nextUp}</Text></Line></>}
        </View>

        {muscles.length > 0 && (
          <View style={s.card}>
            <Text style={type.heading}>Muscles worked</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space(2) }}>
              {muscles.map(([m, n]) => (
                <View key={m} style={s.pill}><Text style={s.pillText}>{cap(m)} <Text style={{ color: color.ironSoft }}>{n}</Text></Text></View>
              ))}
            </View>
            <Text style={type.small}>Give these about 48 hours before training them hard again.</Text>
          </View>
        )}

        <Pressable onPress={() => router.replace({ pathname: '/stretches', params: { kind: 'static', muscles: coolMuscles.join(','), start: '1' } })} style={[s.card, s.head]}>
          <View style={s.badge}><Ionicons name="body-outline" size={18} color={color.iron} /></View>
          <View style={{ flex: 1 }}>
            <Text style={[type.body, { fontWeight: '700' }]}>Cool down</Text>
            <Text style={type.small}>Stretch {coolMuscles.slice(0, 3).join(', ') || 'what you trained'}</Text>
          </View>
          <Ionicons name="chevron-forward" size={18} color={color.ironSoft} />
        </Pressable>

        <Pressable onPress={() => router.back()} style={s.button}>
          <Text style={s.buttonText}>Done</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flex: 1, alignItems: 'center', gap: 2 }}>
      <Text style={[type.title, type.number]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={type.small}>{label}</Text>
    </View>
  );
}

function Line({ icon, children }: { icon: ComponentProps<typeof Ionicons>['name']; children: React.ReactNode }) {
  return (
    <View style={s.line}>
      <Ionicons name={icon} size={18} color={color.ironSoft} />
      <Text style={[type.body, { flex: 1 }]}>{children}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.chalk },
  content: { padding: space(4), paddingBottom: space(16), gap: space(3), maxWidth: 640, width: '100%', alignSelf: 'center' },
  hero: { alignItems: 'center', gap: space(2), paddingTop: space(6), paddingBottom: space(3) },
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(3) },
  split: { flexDirection: 'row', alignItems: 'center' },
  vline: { width: StyleSheet.hairlineWidth, alignSelf: 'stretch', backgroundColor: color.line },
  hline: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  big: { fontSize: textSize.large, fontWeight: '800', letterSpacing: -1, color: color.iron },
  head: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
  badge: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: color.raised, alignItems: 'center', justifyContent: 'center' },
  row: { gap: 2 },
  rowLine: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: space(3) },
  pill: { backgroundColor: color.raised, borderRadius: radius.pill, paddingHorizontal: space(3), paddingVertical: space(1) },
  pillText: { color: color.iron, fontWeight: '700', fontSize: textSize.small },
  button: { ...buttons.filled, marginTop: space(2) },
  buttonText: { ...buttons.filledText },
});
