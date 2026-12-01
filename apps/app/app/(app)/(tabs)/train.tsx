import { useViewing } from '../../../lib/profile';
import { TrainReadiness } from '../../../components/ReadinessCard';
import { useCallback, useEffect, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Pressable } from '../../../components/Tap';
import { router, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { addDays, todayLocal, type Program, type Workout, type WorkoutSummary, instant } from '@forkbell/shared';
import { ApiError } from '../../../lib/api';
import { cachedGet, readCache } from '../../../lib/sync';
import { problem } from '../../../lib/problem';
import { discardWorkout, isWaiting, startWorkout } from '../../../lib/actions';
import { LogPastWorkout } from '../../../components/LogPastWorkout';
import { formatDuration, useUnit } from '../../../lib/units';
import { Elapsed } from '../../../components/Elapsed';
import { Chip } from '../../../components/AmountPicker';
import { YourWeek } from '../../../components/YourWeek';
import { RoutinePreview } from '../../../components/RoutinePreview';
import { PlateCalculator } from '../../../components/PlateCalculator';
import { useAuth } from '../../../lib/auth';
import { TrainingCheckInCard } from '../../../components/CheckInCards';
import { color, radius, space, type, textSize } from '../../../lib/theme';
import { SkeletonRows } from '../../../components/Skeleton';
import { buttons } from '../../../lib/buttons';
import { QUICK_BELL_ROOM } from '../../../components/QuickBell';

const PAGE = 20;

function dayName(date: string) {
  const today = todayLocal();
  if (date === today) return 'Today';
  if (date === addDays(today, -1)) return 'Yesterday';
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const sameYear = y === Number(today.slice(0, 4));
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', ...(sameYear ? {} : { year: 'numeric' }) });
}

/** About how long a session takes: each set plus its rest. */
// ponytail: 40 s a set plus the rest; timed and cardio work counts the same.
function aboutMinutes(r: Program['routines'][number]) {
  const secs = r.exercises.reduce((t, x) => t + x.sets * (40 + x.restSeconds), 0);
  return Math.max(5, Math.round(secs / 60 / 5) * 5);
}

type Starting = 'routine' | 'empty' | 'generate' | null;

export default function Train() {
  // Someone viewing your training (or planning it, as a coach) never starts or logs a workout.
  const viewing = useViewing();
  const units = useUnit();
  const { me } = useAuth();
  const [open, setOpen] = useState<Workout | null>(null);
  const [program, setProgram] = useState<Program | null>(null);
  const [hasPrograms, setHasPrograms] = useState(false);
  const [history, setHistory] = useState<WorkoutSummary[] | null>(null);
  const [more, setMore] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [startError, setStartError] = useState<{ from: Exclude<Starting, null>; message: string } | null>(null);
  const [starting, setStarting] = useState<Starting>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pick, setPick] = useState<string | null>(null);
  const [logPast, setLogPast] = useState(false);
  const [plates, setPlates] = useState(false);

  const load = useCallback(async () => {
    try {
      const [o, p, h] = await Promise.all([
        cachedGet<{ workout: Workout | null }>('/api/workouts/open'),
        cachedGet<{ programs: Program[] }>('/api/programs'),
        cachedGet<{ workouts: WorkoutSummary[] }>(`/api/workouts?limit=${limit}`),
      ]);
      // Opened but never started (you looked and came back): that's not a workout, so it goes.
      const unstarted = o.workout && isWaiting(o.workout.id) ? o.workout : null;
      if (unstarted) void discardWorkout(unstarted).catch(() => {});
      setOpen(unstarted ? null : o.workout);
      setProgram(p.programs.find((x) => x.active) ?? null);
      setHasPrograms(p.programs.length > 0);
      setHistory(h.workouts.filter((w) => w.finishedAt));
      setMore(h.workouts.length >= limit);
      setLoadError(null);
    } catch (e) {
      setLoadError(problem(e));
    }
  }, [limit]);
  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  useEffect(() => setStartError(null), [pick]);

  const start = async (from: Exclude<Starting, null>, routineId?: string) => {
    setStarting(from);
    setStartError(null);
    try {
      const w = await startWorkout(todayLocal(), routineId, from === 'generate');
      router.push({ pathname: '/workout', params: { id: w.id } });
    } catch (e) {
      // Already one going: open that instead.
      const id = e instanceof ApiError && e.status === 409 ? open?.id : null;
      if (id) router.push({ pathname: '/workout', params: { id } });
      else setStartError({ from, message: `Couldn’t start the workout. ${problem(e)}` });
    } finally {
      setStarting(null);
    }
  };

  // A workout you planned for today (Your week) comes first, then the program's next one.
  const plannedToday = me?.preferences.training?.planned?.[todayLocal()];
  const planRest = plannedToday === 'rest';
  const next = program?.routines.find((r) => r.id === (pick ?? (plannedToday && !planRest ? plannedToday : null) ?? program.nextRoutineId)) ?? program?.routines.find((r) => r.id === program.nextRoutineId) ?? null;
  const busy = starting !== null;

  const startProblem = (from: Exclude<Starting, null>, retry: () => void) =>
    startError?.from === from && (
      <View style={s.problem} accessibilityLiveRegion="polite">
        <Text style={[type.small, { flex: 1, color: color.iron }]}>{startError.message}</Text>
        <Pressable onPress={retry} style={s.retry}>
          <Text style={buttons.smallText}>Try again</Text>
        </Pressable>
      </View>
    );

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <ScrollView
        contentContainerStyle={s.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        <View style={s.head}>
          <Text style={type.pageTitle}>Train</Text>
          <View style={{ flexDirection: 'row', gap: space(4) }}>
            <Pressable onPress={() => router.push('/stretches')} style={s.headLink} accessibilityRole="link">
              <Text style={s.link}>Stretches</Text>
            </Pressable>
            <Pressable onPress={() => router.push('/exercises')} style={s.headLink} accessibilityRole="link">
              <Text style={s.link}>Exercises</Text>
            </Pressable>
          </View>
        </View>

        {loadError && (
          <View style={s.problem} accessibilityLiveRegion="polite">
            <Ionicons name="cloud-offline-outline" size={22} color={color.over} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[type.body, { fontWeight: '700' }]}>Couldn’t load your training</Text>
              <Text style={type.small}>{loadError}</Text>
            </View>
            <Pressable onPress={() => void load()} style={s.retry}>
              <Text style={buttons.smallText}>Try again</Text>
            </Pressable>
          </View>
        )}
        {!history && !loadError && <SkeletonRows rows={4} />}

        {open ? (
          <Pressable onPress={() => router.push({ pathname: '/workout', params: { id: open.id } })} style={[s.card, s.live]} accessibilityHint="Opens the workout you’re in">
            <Text style={[type.small, type.number, { color: color.chalk }]}>{isWaiting(open.id) ? 'Ready to start' : <>In progress · <Elapsed startedAt={open.startedAt} /></>}</Text>
            <Text style={[type.title, { color: color.chalk }]}>{open.name}</Text>
            <View style={s.resume}>
              <Text style={s.buttonText}>Resume workout</Text>
              <Ionicons name="chevron-forward" size={18} color={color.chalk} />
            </View>
          </Pressable>
        ) : program && next ? (
          <View style={s.card}>
            <View style={{ gap: 2 }}>
              <Text style={type.small}>{pick ? 'Picked' : plannedToday && !planRest ? 'Today' : 'Next up'}</Text>
              <Text style={s.heroName} numberOfLines={2}>{next.name}</Text>
              <Text style={[type.small, type.number]}>
                {next.exercises.length} {next.exercises.length === 1 ? 'exercise' : 'exercises'} · {next.exercises.reduce((t, x) => t + x.sets, 0)} sets · about {aboutMinutes(next)} min
              </Text>
              <Pressable onPress={() => router.push('/programs')} style={s.programLink} accessibilityRole="link" accessibilityLabel={`${program.name}. Programs`}>
                <Text style={[type.small, { color: color.accent, fontWeight: '700' }]}>{program.name}{program.fromCoach ? ' · from your coach' : ''}</Text>
                <Ionicons name="chevron-forward" size={14} color={color.accent} />
              </Pressable>
            </View>
            {planRest && !pick && <Text style={type.small}>You planned today as a rest day. You can still train.</Text>}
            <View style={s.rule} />
            <RoutinePreview routine={next} onChanged={viewing || program.fromCoach ? undefined : () => void load()} />
            {program.routines.length > 1 && (
              <View style={s.chips}>
                {program.routines.map((r) => (
                  <Chip key={r.id} label={r.name} on={r.id === next.id} onPress={() => setPick(r.id === program.nextRoutineId ? null : r.id)} />
                ))}
              </View>
            )}
            {viewing ? (
              <Text style={type.small}>Only {viewing.name} starts and logs workouts.</Text>
            ) : (
              <Pressable onPress={() => start('routine', next.id)} disabled={busy} style={[s.button, busy && { opacity: 0.5 }]} accessibilityState={{ busy: starting === 'routine', disabled: busy }}>
                <Text style={s.buttonText}>{starting === 'routine' ? 'Starting…' : `Start ${next.name}`}</Text>
              </Pressable>
            )}
            {startProblem('routine', () => start('routine', next.id))}
          </View>
        ) : history ? (
          <View style={s.card}>
            <Text style={type.title}>{hasPrograms ? 'Choose a program' : 'Pick a program'}</Text>
            <Text style={type.body}>
              {hasPrograms
                ? 'None of your programs is running. Choose one and Forkbell lines up each session and suggests the weights.'
                : 'Choose a starter plan and Forkbell suggests the weights for each session, adding a little when you hit the top of your rep range.'}
            </Text>
            <Pressable onPress={() => router.push('/programs')} style={s.button}>
              <Text style={s.buttonText}>{hasPrograms ? 'Choose a program' : 'See programs'}</Text>
            </Pressable>
          </View>
        ) : null}

        {/* Built from the signed-in person's own training days, so only for your own week. */}
        {!viewing && (
          <YourWeek
            program={program}
            finished={(history ?? []).filter((w) => w.date >= todayLocal()).map((w) => ({ date: w.date, name: w.name }))}
            pastDates={(history ?? []).map((w) => w.date)}
            onChanged={load}
            onStart={viewing ? undefined : (id) => void start('routine', id)}
          />
        )}
        {history && (
          <View style={s.tools}>
            {!open && !viewing && (
              <Pressable onPress={() => start('empty')} disabled={busy} style={[s.tool, busy && { opacity: 0.5 }]} accessibilityLabel="Start an empty workout" accessibilityState={{ busy: starting === 'empty', disabled: busy }}>
                <View style={s.toolIcon}><Ionicons name="add" size={22} color={color.iron} /></View>
                <Text style={s.toolText}>{starting === 'empty' ? 'Starting…' : 'Empty workout'}</Text>
              </Pressable>
            )}
            {!open && !viewing && (
              <Pressable onPress={() => start('generate')} disabled={busy} style={[s.tool, busy && { opacity: 0.5 }]} accessibilityLabel="Start a workout picked for you, for your most rested muscles" accessibilityState={{ busy: starting === 'generate', disabled: busy }}>
                <View style={s.toolIcon}><Ionicons name="shuffle" size={20} color={color.iron} /></View>
                <Text style={s.toolText}>{starting === 'generate' ? 'Starting…' : 'Pick for me'}</Text>
              </Pressable>
            )}
            <Pressable onPress={() => setPlates(true)} style={s.tool} accessibilityLabel="Plate calculator">
              <View style={s.toolIcon}><Ionicons name="barbell-outline" size={20} color={color.iron} /></View>
              <Text style={s.toolText}>Plates</Text>
            </Pressable>
            {!viewing && <Pressable onPress={() => setLogPast(true)} style={s.tool} accessibilityLabel="Log a past workout">
              <View style={s.toolIcon}><Ionicons name="time-outline" size={20} color={color.iron} /></View>
              <Text style={s.toolText}>Log past</Text>
            </Pressable>}
          </View>
        )}
        {startProblem('empty', () => start('empty'))}
        {startProblem('generate', () => start('generate'))}

        <TrainingCheckInCard />
        <TrainReadiness />

        {history && history.length > 0 && <Text style={s.section} accessibilityRole="header">History</Text>}
        {history && history.length > 0 && (
          <View style={s.list}>
            {history.map((w, i) => {
              const d = new Date(`${w.date}T12:00:00`);
              return (
                <Pressable
                  key={w.id}
                  onPress={() => router.push({ pathname: '/workout', params: { id: w.id } })}
                  style={({ pressed }) => [s.item, i > 0 && s.itemSep, pressed && { opacity: 0.7 }]}
                  accessibilityRole="button"
                  accessibilityLabel={`${w.name}, ${dayName(w.date)}`}
                  accessibilityHint="Opens the workout to change its sets, day or time"
                >
                  <View style={s.date}>
                    <Text style={[type.label, { fontSize: textSize.caption }]}>{d.toLocaleDateString(undefined, { weekday: 'short' })}</Text>
                    <Text style={[s.dateNum, type.number]}>{d.getDate()}</Text>
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[type.body, { fontWeight: '600' }]} numberOfLines={1}>{w.name}</Text>
                    <Text style={[type.small, type.number]} numberOfLines={1}>
                      {w.sets} {w.sets === 1 ? 'set' : 'sets'}{w.volumeKg ? ` · ${units.label(w.volumeKg)}` : ''}
                      {w.finishedAt ? ` · ${formatDuration((instant(w.finishedAt) - instant(w.startedAt)) / 1000)}` : ''}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={18} color={color.ironSoft} />
                </Pressable>
              );
            })}
          </View>
        )}
        {history && more && (
          <Pressable onPress={() => setLimit((n) => n + PAGE)} style={s.more}>
            <Text style={s.link}>Show more</Text>
          </Pressable>
        )}
        {history && history.length === 0 && !open && <Text style={type.small}>Finished workouts show up here.</Text>}
      </ScrollView>
      <LogPastWorkout visible={logPast} program={program} onClose={() => setLogPast(false)} />
      <PlateCalculator visible={plates} weightKg={null} exercise={null} unit={me?.weightUnit ?? 'lb'} onClose={() => setPlates(false)} />
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.chalk },
  content: { padding: space(4), paddingBottom: QUICK_BELL_ROOM, gap: space(4), maxWidth: 640, width: '100%', alignSelf: 'center' },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  headLink: { minHeight: 44, justifyContent: 'center' },
  link: { color: color.accent, fontWeight: '700', fontSize: textSize.control },
  problem: { flexDirection: 'row', alignItems: 'center', gap: space(3), backgroundColor: color.dangerBg, borderRadius: radius.card, padding: space(4) },
  retry: { ...buttons.small, minHeight: 44 },
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(3) },
  heroName: { fontSize: textSize.large, fontWeight: '800', letterSpacing: -1, color: color.iron },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: color.line },
  live: { backgroundColor: color.iron },
  resume: { flexDirection: 'row', alignItems: 'center', gap: space(1), marginTop: space(2) },
  programLink: { flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', minHeight: 44 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space(2) },
  button: { ...buttons.filled, marginTop: space(2) },
  buttonText: { ...buttons.filledText },
  tools: { flexDirection: 'row', backgroundColor: color.card, borderRadius: radius.card, paddingVertical: space(3) },
  tool: { flex: 1, alignItems: 'center', gap: space(1), minHeight: 44, paddingHorizontal: space(1) },
  toolIcon: { width: 44, height: 44, borderRadius: radius.pill, backgroundColor: color.raised, alignItems: 'center', justifyContent: 'center' },
  // Centred line by line: "Empty workout" wraps onto two lines on a phone.
  toolText: { fontSize: textSize.small, fontWeight: '600', color: color.iron, textAlign: 'center' },
  section: { ...type.heading, marginTop: space(3) },
  list: { backgroundColor: color.card, borderRadius: radius.card, overflow: 'hidden' },
  item: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: space(4), paddingVertical: space(3), gap: space(3), minHeight: 60 },
  itemSep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  date: { width: 36, alignItems: 'center' },
  dateNum: { fontSize: textSize.title, fontWeight: '800', color: color.iron },
  more: { alignSelf: 'center', minHeight: 44, justifyContent: 'center', paddingHorizontal: space(3) },
});
