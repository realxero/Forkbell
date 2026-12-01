import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from './Tap';
import Ionicons from '@expo/vector-icons/Ionicons';
import { addDays, goalsAtKcal, todayLocal, trainingCheckIn, weekStart, type FoodCheckIn, type TrainingWeek } from '@forkbell/shared';
import { api, put } from '../lib/api';
import { useAuth } from '../lib/auth';
import { readCache, writeCache } from '../lib/sync';
import { useViewing } from '../lib/profile';
import { showToast } from '../lib/toast';
import { buttons } from '../lib/buttons';
import { color, radius, space, textSize, type } from '../lib/theme';

const gotIt = (key: string) => readCache<boolean>(key) === true;

/** Weekly food check-in on Progress: shown each week until you tap Got it. */
export function FoodCheckInCard({ checkIn, unit, onChanged }: { checkIn: FoodCheckIn; unit: 'lb' | 'kg'; onChanged: () => void }) {
  const { me, refreshMe } = useAuth();
  const viewing = useViewing();
  const key = `device:checkin:food:${checkIn.weekOf}`;
  const [hidden, setHidden] = useState(gotIt(key));
  if (hidden || viewing) return null;
  const kg = (v: number | null) => (v === null ? '–' : `${v > 0 ? '+' : ''}${(unit === 'lb' ? v * 2.20462 : v).toFixed(1)} ${unit}`);
  const apply = async () => {
    if (!checkIn.suggestion || !me) return;
    const before = me.goals;
    await put('/api/me/goals', { ...goalsAtKcal(before, checkIn.suggestion.kcal), shiftWeekdays: true });
    await refreshMe();
    onChanged();
    showToast(`Calorie goal set to ${checkIn.suggestion.kcal.toLocaleString()}`, { action: { label: 'Undo', run: async () => { await put('/api/me/goals', { ...before, shiftWeekdays: true }); await refreshMe(); onChanged(); } } });
  };
  // An automatic check-in already changed the goal: Undo puts the old goals back.
  const undo = async () => {
    const old = me?.preferences.checkInUndo;
    if (!me || !old) return;
    await put('/api/me/goals', { ...old, shiftWeekdays: true });
    await put('/api/me/preferences', { ...me.preferences, checkInUndo: null });
    await refreshMe();
    onChanged();
    showToast(`Calorie goal back to ${old.kcal?.toLocaleString() ?? 'what it was'}`);
  };
  return (
    <View style={s.card}>
      <Head icon="clipboard-outline" tint={color.accent} title="Weekly check-in" onDone={() => { writeCache(key, true); setHidden(true); }} />
      <View style={s.stats}>
        <Stat label="Avg kcal" value={checkIn.avgKcal ? checkIn.avgKcal.toLocaleString() : '–'} />
        <View style={s.split} />
        <Stat label="Days logged" value={`${checkIn.loggedDays} of 7`} />
        <View style={s.split} />
        <Stat label="Trend" value={kg(checkIn.actualKg)} />
      </View>
      <Text style={type.body}>{checkIn.verdict}</Text>
      {checkIn.applied && (
        <Text style={[type.body, { fontWeight: '700' }]}>
          Your calorie goal moved to {checkIn.applied.toKcal.toLocaleString()}{checkIn.applied.fromKcal ? ` (from ${checkIn.applied.fromKcal.toLocaleString()})` : ''}, with carbs and fat to match.
        </Text>
      )}
      {(checkIn.sodium || checkIn.fiber) && (
        <Text style={type.small}>
          {checkIn.sodium ? `Sodium averaged ${checkIn.sodium.avg.toLocaleString()} mg${checkIn.sodium.daysOver ? ` (over 2,300 on ${checkIn.sodium.daysOver} days)` : ''}. ` : ''}
          {checkIn.fiber ? `Fiber averaged ${checkIn.fiber.avg} g${checkIn.fiber.daysUnder ? ` (under 28 on ${checkIn.fiber.daysUnder} days)` : ''}.` : ''}
        </Text>
      )}
      {(checkIn.applied || (checkIn.suggestion && !me?.preferences.dietBreak && !me?.preferences.reverseDiet)) && (
      <View style={s.actions}>
        {checkIn.applied && (
          <Pressable onPress={undo} style={s.primary}>
            <Text style={s.primaryText}>Undo</Text>
          </Pressable>
        )}
        {checkIn.suggestion && !me?.preferences.dietBreak && !me?.preferences.reverseDiet && (
          <Pressable onPress={apply} style={s.primary}>
            <Text style={s.primaryText}>Use {checkIn.suggestion.kcal.toLocaleString()} kcal</Text>
          </Pressable>
        )}
      </View>
      )}
    </View>
  );
}

/** Last week's training in one line and one adjustment. On Train, once a week. */
export function TrainingCheckInCard() {
  const viewing = useViewing();
  const today = todayLocal();
  const lastWeek = addDays(weekStart(today), -7);
  const key = `device:checkin:train:${lastWeek}`;
  const [hidden, setHidden] = useState(gotIt(key));
  const [w, setW] = useState<TrainingWeek | null>(null);
  useEffect(() => {
    if (hidden) return;
    api<TrainingWeek>(`/api/workouts/review?from=${lastWeek}&to=${addDays(lastWeek, 6)}`).then(setW, () => setW(null));
  }, [hidden, lastWeek]);
  if (hidden || !w || viewing) return null;
  const c = trainingCheckIn(w);
  // Green marks a good week (a success mark); a week to hold steady stays neutral,
  // because red means over a goal, not a quiet week.
  const tint = c.tone === 'good' ? color.iron : c.tone === 'hold' ? color.ironSoft : color.accent;
  return (
    <View style={s.card}>
      <Head icon={c.tone === 'good' ? 'trophy-outline' : c.tone === 'hold' ? 'pause-circle-outline' : 'trending-up-outline'} tint={tint} title="Last week" onDone={() => { writeCache(key, true); setHidden(true); }} />
      <Text style={[type.title, type.number]}>{c.headline}</Text>
      <Text style={type.body}>{c.advice}</Text>
    </View>
  );
}

/** Icon, title, and Got it, which hides the card until next week. */
function Head({ icon, tint, title, onDone }: { icon: keyof typeof Ionicons.glyphMap; tint: string; title: string; onDone: () => void }) {
  return (
    <View style={s.head}>
      <View style={s.badge}>
        <Ionicons name={icon} size={18} color={tint} />
      </View>
      <Text style={[type.title, { flex: 1 }]} accessibilityRole="header">{title}</Text>
      <Pressable onPress={onDone} hitSlop={8} style={s.done} accessibilityLabel={`Got it, hide ${title.toLowerCase()} until next week`}>
        <Text style={s.doneText}>Got it</Text>
      </Pressable>
    </View>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={s.stat}>
      <Text style={[s.value, type.number]} numberOfLines={1} adjustsFontSizeToFit>{value}</Text>
      <Text style={type.small} numberOfLines={1}>{label}</Text>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(3) },
  head: { flexDirection: 'row', alignItems: 'center', gap: space(3) },
  badge: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: color.raised, alignItems: 'center', justifyContent: 'center' },
  done: { minHeight: 44, justifyContent: 'center' },
  doneText: { color: color.accent, fontWeight: '700', fontSize: textSize.control },
  stats: { flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: color.line, paddingVertical: space(3) },
  stat: { flex: 1, gap: 2 },
  value: { fontSize: textSize.title, fontWeight: '800', color: color.iron },
  split: { width: StyleSheet.hairlineWidth, backgroundColor: color.line, marginHorizontal: space(3) },
  actions: { flexDirection: 'row', gap: space(3), alignItems: 'center' },
  primary: { ...buttons.small, minHeight: 44 },
  primaryText: buttons.smallText,
});
