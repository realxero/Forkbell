import { useAuth } from '../lib/auth';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from './Tap';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { addDays, sumEntries, todayLocal, type DiaryDay, type DiaryEntry, type Meal, type SavedMeal, entryName, entryAmountText } from '@forkbell/shared';
import { deleteSavedMeal, logItems } from '../lib/actions';
import { cachedGet } from '../lib/sync';
import { confirm } from '../lib/confirm';
import { MEAL_NAMES } from './AmountPicker';
import { FoodIcon } from './FoodIcon';
import { color, radius, space, type } from '../lib/theme';
import { buttons } from '../lib/buttons';

const dayName = (date: string) => {
  const t = todayLocal();
  if (date === addDays(t, -1)) return 'Yesterday';
  if (date === t) return 'Today';
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
};

/**
 * Above Recent foods on the add screen: your saved meals, and this meal from
 * earlier days (step back with ‹ ›). One tap logs the whole thing.
 */
export function MealShortcuts({ date, meal, onLogged }: { date: string; meal: Meal; onLogged: (text: string) => void }) {
  const { me } = useAuth();
  const [saved, setSaved] = useState<SavedMeal[]>([]);
  const [back, setBack] = useState(1); // days before `date` to look from
  const [prev, setPrev] = useState<{ date: string; entries: DiaryEntry[] } | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    cachedGet<{ meals: SavedMeal[] }>('/api/meals').then((r) => setSaved(r.meals), () => setSaved([]));
  }, []);

  // The nearest earlier day (up to two weeks back) with food in this meal.
  useEffect(() => {
    let live = true;
    (async () => {
      setPrev(undefined);
      for (let i = back; i <= back + 13; i++) {
        const d = addDays(date, -i);
        try {
          const day = await cachedGet<DiaryDay>(`/api/diary/${d}`);
          const entries = day.entries.filter((e) => e.meal === meal);
          if (entries.length) {
            if (live) setPrev({ date: d, entries });
            return;
          }
        } catch {
          /* offline and not on this device: keep looking */
        }
      }
      if (live) setPrev(null);
    })();
    return () => {
      live = false;
    };
  }, [date, meal, back]);

  const logAll = async (items: { food: DiaryEntry['food']; grams: number }[], label: string) => {
    setBusy(true);
    try {
      await logItems(date, meal, items);
      onLogged(label);
    } finally {
      setBusy(false);
    }
  };

  return (
    <View style={{ gap: space(3) }}>
      {prev !== null && (
        <View style={s.card}>
          <View style={s.head}>
            <Text style={[type.heading, { flex: 1 }]}>Previous {MEAL_NAMES[meal].toLowerCase()}</Text>
            {prev && (
              <>
                <Pressable onPress={() => setBack(addDaysBetween(prev.date, date) + 1)} style={s.step} accessibilityLabel="Earlier">
                  <Ionicons name="chevron-back" size={20} color={color.iron} />
                </Pressable>
                <Text style={[type.small, { fontWeight: '700' }]}>{dayName(prev.date)}</Text>
                <Pressable disabled={back <= 1} onPress={() => setBack(1)} accessibilityLabel="Most recent" style={[s.step, back <= 1 && { opacity: 0.3 }]}>
                  <Ionicons name="chevron-forward" size={20} color={color.iron} />
                </Pressable>
              </>
            )}
          </View>
          {prev === undefined ? (
            <Text style={type.small}>Looking…</Text>
          ) : (
            <>
              {prev.entries.map((e) => (
                <View key={e.id} style={s.row}>
                  <FoodIcon name={e.food.name} brand={e.food.brand} size={28} />
                  <Text style={[type.body, { flex: 1 }]} numberOfLines={1}>{entryName(e)}</Text>
                  <Text style={[type.small, type.number]}>{entryAmountText(e, me?.weightUnit ?? 'lb')}</Text>
                </View>
              ))}
              <Pressable disabled={busy} onPress={() => logAll(prev.entries, `${MEAL_NAMES[meal]} from ${dayName(prev.date).toLowerCase()}`)} style={[s.button, busy && { opacity: 0.5 }]}>
                <Text style={s.buttonText}>Log all · {sumEntries(prev.entries).kcal} kcal</Text>
              </Pressable>
            </>
          )}
        </View>
      )}

      {saved.length > 0 && (
        <View style={s.card}>
          <Text style={type.heading}>Saved meals</Text>
          {saved.map((m) => (
            <Pressable
              key={m.id}
              disabled={busy}
              onPress={() => logAll(m.items, m.name)}
              onLongPress={async () => (await confirm(`Remove “${m.name}”?`, 'The foods themselves stay.', 'Remove')) && (await deleteSavedMeal(m), setSaved((x) => x.filter((y) => y.id !== m.id)))}
              style={({ pressed }) => [s.row, pressed && { opacity: 0.6 }]}
              accessibilityHint="Logs every food in it. Hold to remove it."
            >
              <View style={s.mealIcon}><Ionicons name="bookmark-outline" size={16} color={color.iron} /></View>
              <View style={{ flex: 1 }}>
                <Text style={type.body} numberOfLines={1}>{m.name}</Text>
                <Text style={type.small} numberOfLines={1}>{m.items.map((i) => i.food.name).join(', ')}</Text>
              </View>
              <Text style={[type.small, type.number, { fontWeight: '700' }]}>{sumEntries(m.items).kcal} kcal</Text>
              <View style={s.plus}><Ionicons name="add" size={20} color={color.iron} /></View>
            </Pressable>
          ))}
          <Text style={type.small}>Save more by holding a food in the diary → Select several → Save as meal.</Text>
        </View>
      )}

    </View>
  );
}

const addDaysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);

const s = StyleSheet.create({
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(2) },
  step: { width: 36, height: 44, alignItems: 'center', justifyContent: 'center' },
  plus: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: color.raised, alignItems: 'center', justifyContent: 'center' },
  head: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  row: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingVertical: 4 },
  mealIcon: { width: 32, height: 32, borderRadius: radius.pill, backgroundColor: color.raised, alignItems: 'center', justifyContent: 'center' },
  button: { ...buttons.filled, marginTop: space(1) },
  buttonText: { ...buttons.filledText },
});
