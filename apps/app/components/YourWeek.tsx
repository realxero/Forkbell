import { useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { Pressable } from './Tap';
import { SheetFrame } from './Sheet';
import Ionicons from '@expo/vector-icons/Ionicons';
import { addDays, blockWeek, planTrainingWeek, starterFor, STARTER_PROGRAMS, todayLocal, weekStart, weeksTrainedInARow, type Program } from '@forkbell/shared';
import { readCache, writeCache } from '../lib/sync';
import { post, put } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Chip } from './AmountPicker';
import { RoutinePreview } from './RoutinePreview';
import { buttons } from '../lib/buttons';
import { color, radius, space, type, textSize } from '../lib/theme';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const NARROW = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

/**
 * Your week on Train: pick the days you train, and the program's workouts are
 * laid over the next 7 days in order. A missed day moves the plan along.
 */
export function YourWeek({ program, finished, pastDates = [], onChanged, onStart }: { program: Program | null; finished: { date: string; name: string }[]; pastDates?: string[]; onChanged: () => void; onStart?: (routineId: string) => void }) {
  const { me, refreshMe } = useAuth();
  const [editing, setEditing] = useState(false);
  const saved = me?.preferences.training?.trainingDays ?? [];
  const [days, setDays] = useState<number[]>(saved);
  const [error, setError] = useState<string | null>(null);
  /** the day you're planning */
  const [planning, setPlanning] = useState<string | null>(null);
  const today = todayLocal();
  if (!me) return null;
  const planned = me.preferences.training?.planned ?? {};
  const plan = planTrainingWeek(program, saved, today, finished, planned);

  // Plan a day ahead: a workout or rest, or null to follow the program again. Nothing starts.
  const planDay = async (date: string, pick: string | null) => {
    setError(null);
    // Past days are dropped, so the list stays a week or so long.
    const next = Object.fromEntries(Object.entries(planned).filter(([d]) => d >= today && d !== date));
    if (pick) next[date] = pick;
    try {
      await put('/api/me/preferences', { ...me.preferences, training: { ...me.preferences.training, planned: next } });
      await refreshMe();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const day = plan.find((d) => d.date === planning) ?? null;
  const dayName = (d: string) => (d === today ? 'Today' : new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' }));

  const save = async () => {
    setError(null);
    try {
      await put('/api/me/preferences', { ...me.preferences, training: { ...me.preferences.training, trainingDays: [...days].sort() } });
      await refreshMe();
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const useStarter = async () => {
    setError(null);
    try {
      await post('/api/programs/starter', { key: starterFor(days.length) });
      await save();
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  const starter = STARTER_PROGRAMS.find((p) => p.key === starterFor(days.length));

  return (
    <View style={s.card}>
      <View style={s.head}>
        <Text style={[type.title, { flex: 1 }]}>Your week</Text>
        <Pressable onPress={() => { setDays(saved); setEditing(true); }} hitSlop={8}>
          <Text style={s.link}>{saved.length ? 'Change days' : 'Pick your days'}</Text>
        </Pressable>
      </View>
      {saved.length === 0 && !program ? (
        <Text style={type.small}>Pick the days you train and Forkbell lays out your program over the week.</Text>
      ) : (
        <View style={s.week}>
          {plan.map((d) => {
            const isToday = d.date === today;
            return (
              <Pressable
                key={d.date}
                onPress={() => (d.done ? null : setPlanning(d.date))}
                disabled={!!d.done || !program}
                style={[s.day, isToday && s.today]}
                accessibilityRole="button"
                accessibilityLabel={`${dayName(d.date)}: ${d.done ?? d.routine?.name ?? 'rest'}${d.planned ? ', planned by you' : ''}`}
                accessibilityHint={d.done ? undefined : 'Plan this day'}
              >
                <Text style={[type.label, isToday && { color: color.accent }]}>{NARROW[d.weekday]}</Text>
                {d.done ? (
                  <Ionicons name="checkmark-circle" size={22} color={color.iron} />
                ) : d.routine ? (
                  <View style={s.workoutDot} />
                ) : (
                  <View style={[s.dot, { backgroundColor: color.track }]} />
                )}
                <Text style={[s.name, !d.routine && !d.done && { color: color.ironSoft }]} numberOfLines={2} maxFontSizeMultiplier={1.4}>
                  {d.done ?? d.routine?.name ?? 'Rest'}
                </Text>
                {d.planned && <View style={s.mine} />}
              </Pressable>
            );
          })}
        </View>
      )}
      {saved.length > 0 && !program && <Text style={type.small}>No active program yet: tap Change days for a starter that fits.</Text>}
      {program && <Text style={type.small}>Tap a day to plan it.</Text>}
      {error && !editing && <Text style={{ color: color.over }}>{error}</Text>}
      {program && <Deload pastDates={pastDates} />}

      <Modal visible={!!day} transparent animationType="fade" onRequestClose={() => setPlanning(null)}>
        {day && program && (
          <SheetFrame onClose={() => setPlanning(null)} kind="dialog">
            <Text style={type.title}>{dayName(day.date)}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space(2) }}>
              {program.routines.map((r) => (
                <Chip key={r.id} label={r.name} on={day.routine?.id === r.id} onPress={() => void planDay(day.date, r.id)} />
              ))}
              <Chip label="Rest" on={!day.routine} onPress={() => void planDay(day.date, 'rest')} />
            </View>
            {day.routine ? <RoutinePreview routine={day.routine} onChanged={onChanged} onLeave={() => setPlanning(null)} /> : <Text style={type.small}>A rest day.</Text>}
            {day.planned && (
              <Pressable onPress={() => void planDay(day.date, null)} style={buttons.link} accessibilityRole="button">
                <Text style={s.link}>Follow the program instead</Text>
              </Pressable>
            )}
            {error && <Text style={{ color: color.over }}>{error}</Text>}
            {day.date === today && day.routine && onStart ? (
              <Pressable
                onPress={() => {
                  const id = day.routine!.id;
                  setPlanning(null);
                  onStart(id);
                }}
                style={s.primary}
                accessibilityRole="button"
              >
                <Text style={s.primaryText}>Start {day.routine.name} now</Text>
              </Pressable>
            ) : (
              <Pressable onPress={() => setPlanning(null)} style={s.secondary} accessibilityRole="button">
                <Text style={s.secondaryText}>Done</Text>
              </Pressable>
            )}
          </SheetFrame>
        )}
      </Modal>

      <Modal visible={editing} transparent animationType="fade" onRequestClose={() => setEditing(false)}>
        <SheetFrame onClose={() => setEditing(false)} kind="dialog">
          <Text style={type.title}>Which days do you train?</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space(2) }}>
            {DAYS.map((name, i) => (
              <Chip role="checkbox" key={name} label={name} on={days.includes(i)} onPress={() => setDays((x) => (x.includes(i) ? x.filter((y) => y !== i) : [...x, i]))} />
            ))}
          </View>
          <Text style={type.small}>{days.length} {days.length === 1 ? 'day' : 'days'} a week. Rest days are part of the plan.</Text>
          {!program && days.length > 0 && starter && (
            <View style={s.starter}>
              <Text style={[type.body, { fontWeight: '700' }]}>Suggested: {starter.name}</Text>
              <Text style={type.small}>A good fit for {days.length} {days.length === 1 ? 'day' : 'days'} a week. You can change it any time in Programs.</Text>
              <Pressable onPress={useStarter} style={s.primary}><Text style={s.primaryText}>Use {starter.name} and save</Text></Pressable>
            </View>
          )}
          {error && <Text style={{ color: color.over }}>{error}</Text>}
          <Pressable onPress={save} style={program ? s.primary : s.secondary}>
            <Text style={program ? s.primaryText : s.secondaryText}>Save days</Text>
          </Pressable>
        </SheetFrame>
      </Modal>
    </View>
  );
}

/**
 * After several weeks of training in a row, offer a lighter week: half the sets
 * at about 90% of the weight. Workouts started from the program that week come
 * out lighter, and next week's targets pick up from the last full week.
 */
function Deload({ pastDates }: { pastDates: string[] }) {
  const { me, refreshMe } = useAuth();
  const today = todayLocal();
  const [notNow, setNotNow] = useState(readCache<string>('device:deload:notnow') === weekStart(today));
  if (!me) return null;
  const training = me.preferences.training;
  const d = training.deload;
  const on = !!d.from && !!d.until && today >= d.from && today <= d.until;
  const inARow = weeksTrainedInARow(pastDates, today, d.until);
  const save = async (deload: typeof d) => {
    await put('/api/me/preferences', { ...me.preferences, training: { ...training, deload } });
    await refreshMe();
  };
  const day = (x: string) => new Date(`${x}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long' });
  if (on) {
    return (
      <View style={s.starter}>
        <Text style={type.body}>Deload week until {day(d.until!)}: half the sets at about 90% of the weight. Next week picks up where you left off.</Text>
        <Pressable onPress={() => save({ ...d, until: addDays(today, -1) })} style={buttons.link} accessibilityRole="button">
          <Text style={s.link}>End it now</Text>
        </Pressable>
      </View>
    );
  }
  const block = blockWeek(inARow, d.every);
  if (block) {
    return (
      <Text style={type.small}>
        Week {block.week} of {block.of} in this block: leave about {block.rir} {block.rir === 1 ? 'rep' : 'reps'} in reserve on your top sets (RPE {10 - block.rir}).{block.week === block.of ? ' A deload week comes next.' : ''}
      </Text>
    );
  }
  if (notNow || d.every === 0 || inARow < d.every) return null;
  return (
    <View style={s.starter}>
      <Text style={type.body}>{inARow} weeks of training in a row. A lighter week now helps you recover and come back stronger.</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space(2) }}>
        <Pressable onPress={() => save({ ...d, from: today, until: addDays(today, 6) })} style={s.secondary} accessibilityRole="button">
          <Text style={s.secondaryText}>Start a deload week</Text>
        </Pressable>
        <Pressable onPress={() => { writeCache('device:deload:notnow', weekStart(today)); setNotNow(true); }} style={buttons.link} accessibilityRole="button">
          <Text style={s.link}>Not now</Text>
        </Pressable>
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(3) },
  head: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  link: { color: color.accent, fontWeight: '700', fontSize: textSize.control },
  week: { flexDirection: 'row', gap: 4 },
  day: { flex: 1, alignItems: 'center', gap: 6, paddingVertical: space(2), borderRadius: radius.input, minHeight: 44 },
  today: { backgroundColor: color.raised },
  /** a workout still to do: an iron ring that fills with a tick when done */
  workoutDot: { width: 22, height: 22, borderRadius: 11, borderWidth: 2.5, borderColor: color.iron },
  dot: { width: 8, height: 8, borderRadius: 4, marginVertical: 7 },
  /** a day you planned yourself */
  mine: { width: 14, height: 2, borderRadius: 1, backgroundColor: color.iron },
  name: { fontSize: 10, fontWeight: '700', color: color.iron, textAlign: 'center', paddingHorizontal: 2 },
  starter: { backgroundColor: color.infoBg, borderRadius: radius.row, padding: space(3), gap: space(2) },
  primary: { ...buttons.small, minHeight: 44 },
  primaryText: buttons.smallText,
  secondary: { ...buttons.quiet, paddingVertical: space(3), minHeight: 44 },
  secondaryText: { ...buttons.quietText, fontSize: textSize.control },
});
