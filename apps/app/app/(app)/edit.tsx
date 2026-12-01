import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from 'react-native';
import { Pressable } from '../../components/Tap';
import { router, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import type { DiaryEntry } from '@forkbell/shared';
import { api, ApiError } from '../../lib/api';
import { changeEntryNutrition, findCachedEntry, updateEntry } from '../../lib/actions';
import { forAmount, entryName } from '@forkbell/shared';
import { TextInput } from 'react-native';
import { removeWithUndo } from '../../components/EntryMenu';
import { AmountPicker } from '../../components/AmountPicker';
import { color, space, type, textSize, radius } from '../../lib/theme';
import { SkeletonCards } from '../../components/Skeleton';
import { TimeField } from '../../components/TimeField';

/** Change an entry's amount or meal, or remove it. */
export default function EditEntry() {
  const [name, setName] = useState('');
  const { id } = useLocalSearchParams<{ id: string }>();
  const [entry, setEntry] = useState<DiaryEntry | null>(null);
  // The name box starts with what the entry is called now.
  useEffect(() => {
    if (entry) setName(entryName(entry));
  }, [entry?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState<string | null>(null);
  // When it was eaten; only sent if you change it.
  const [eatenAt, setEatenAt] = useState<Date | null>(null);

  useEffect(() => {
    const cached = findCachedEntry(id);
    api<{ entry: DiaryEntry }>(`/api/diary/entry/${id}`).then(
      (r) => setEntry(r.entry),
      (e) => (cached && (e instanceof ApiError ? e.status === 0 || e.status === 404 : false) ? setEntry(cached) : setError(e instanceof Error ? e.message : String(e))),
    );
  }, [id]);

  const remove = async () => {
    try {
      router.back();
      await removeWithUndo(entry!);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <SafeAreaView style={s.screen}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={s.head}>
          <Text style={type.title}>Edit entry</Text>
          <Pressable onPress={() => router.back()} hitSlop={12}>
            <Text style={s.link}>Cancel</Text>
          </Pressable>
        </View>
        {!entry ? (
          error ? <Text style={[s.error, { padding: space(4) }]}>{error}</Text> : <SkeletonCards count={2} style={{ padding: space(4) }} />
        ) : (
          <AmountPicker
            food={entry.food}
            initialGrams={entry.grams}
            initialAmount={entry.amount && entry.unit ? { amount: entry.amount, unit: entry.unit } : null}
            initialMeal={entry.meal}
            date={entry.date}
            submitLabel={() => 'Save'}
            error={error}
            onSubmit={async (grams, meal, said) => {
              setError(null);
              try {
                const renamed = name.trim() === entryName(entry) ? {} : { name: name.trim() === entry.food.name ? '' : name.trim() };
                await updateEntry(entry, { grams, meal, amount: said.amount, unit: said.unit, ...renamed, ...(eatenAt ? { loggedAt: eatenAt.toISOString() } : {}) });
                router.back();
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            {!entry.planned && (
              <View style={s.timeRow}>
                <Text style={[type.body, { flex: 1 }]}>Eaten at</Text>
                <TimeField
                  label="Eaten at"
                  value={eatenAt ?? (entry.loggedAt ? new Date(entry.loggedAt) : new Date(`${entry.date}T12:00:00`))}
                  onChange={(d) => {
                    // The time you pick, on the day the entry is for.
                    const [y, m, day] = entry.date.split('-').map(Number) as [number, number, number];
                    setEatenAt(new Date(y, m - 1, day, d.getHours(), d.getMinutes()));
                  }}
                />
              </View>
            )}
            <View style={{ gap: space(1), marginTop: space(4) }}>
              <Text style={type.small}>Name in your diary</Text>
              <TextInput value={name} onChangeText={setName} placeholder={entry.food.name} placeholderTextColor={color.placeholder} style={s.nameInput} accessibilityLabel="Name in your diary" returnKeyType="done" />
              <Text style={type.small}>Changes just this entry; {entry.food.name} keeps its name everywhere else. Saved with Save above.</Text>
            </View>
            <FixNumbers entry={entry} onDone={() => router.back()} />
            <Pressable onPress={remove} style={s.remove} accessibilityLabel={`Remove ${entry.food.name}`}>
              <Text style={s.removeText}>Remove from diary</Text>
            </Pressable>
          </AmountPicker>
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

/**
 * Correct this entry's calories and macros (a label that differs, a home
 * recipe). Only this entry changes; the food and other days stay as they were.
 */
function FixNumbers({ entry, onDone }: { entry: DiaryEntry; onDone: () => void }) {
  const now = forAmount(entry.food.per100, entry.grams);
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ kcal: String(now.kcal), protein: String(now.protein), carbs: String(now.carbs), fat: String(now.fat) });
  const [error, setError] = useState<string | null>(null);
  if (!open)
    return (
      <Pressable onPress={() => setOpen(true)} style={{ alignSelf: 'center', padding: space(2) }}>
        <Text style={s.link}>Correct the calories or macros</Text>
      </Pressable>
    );
  const num = (k: keyof typeof v) => Number(v[k].replace(',', '.'));
  const field = (k: keyof typeof v, label: string) => (
    <View style={{ flex: 1, gap: 2 }}>
      <Text style={type.small}>{label}</Text>
      <TextInput value={v[k]} onChangeText={(t) => setV({ ...v, [k]: t })} keyboardType="decimal-pad" style={s.input} accessibilityLabel={label} />
    </View>
  );
  const save = async () => {
    setError(null);
    const t = { kcal: num('kcal'), protein: num('protein'), carbs: num('carbs'), fat: num('fat') };
    if (Object.values(t).some((x) => !(x >= 0))) return setError('Enter numbers of 0 or more.');
    // The same check as foods you type in: the macros have to be able to make those calories.
    const fromMacros = t.protein * 4 + t.carbs * 4 + t.fat * 9;
    if (t.kcal > 20 && Math.abs(fromMacros - t.kcal) > Math.max(40, t.kcal * 0.35)) return setError(`Those macros make about ${Math.round(fromMacros)} kcal, not ${t.kcal}. Check the numbers.`);
    try {
      await changeEntryNutrition(entry, t);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <View style={s.fix}>
      <Text style={[type.body, { fontWeight: '700' }]}>For the {entry.grams} g you logged</Text>
      <View style={{ flexDirection: 'row', gap: space(2) }}>
        {field('kcal', 'Calories')}
        {field('protein', 'Protein g')}
      </View>
      <View style={{ flexDirection: 'row', gap: space(2) }}>
        {field('carbs', 'Carbs g')}
        {field('fat', 'Fat g')}
      </View>
      <Text style={type.small}>Only this entry changes. {entry.food.name} keeps its numbers everywhere else.</Text>
      {error && <Text style={s.error}>{error}</Text>}
      <Pressable onPress={save} style={s.save}><Text style={s.saveText}>Save these numbers</Text></Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  fix: { gap: space(2), marginHorizontal: space(4), marginTop: space(2), padding: space(3), borderRadius: radius.card, backgroundColor: color.card, borderWidth: 1, borderColor: color.line },
  input: { ...type.body, backgroundColor: color.chalk, borderWidth: 1, borderColor: color.line, borderRadius: radius.input, padding: space(2) },
  save: { backgroundColor: color.accent, borderRadius: radius.input, paddingVertical: space(3), alignItems: 'center' },
  saveText: { color: color.onAccent, fontWeight: '700', fontSize: textSize.control },
  screen: { flex: 1, backgroundColor: color.chalk },
  head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: space(4) },
  link: { color: color.accent, fontWeight: '700', fontSize: textSize.body },
  error: { ...type.body, color: color.over },
  nameInput: { ...type.body, backgroundColor: color.card, borderWidth: 1, borderColor: color.line, borderRadius: radius.input, padding: space(3), color: color.iron },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: space(3), marginTop: space(4), minHeight: 44 },
  remove: { alignSelf: 'center', padding: space(3), marginTop: space(2) },
  removeText: { color: color.over, fontWeight: '700', fontSize: textSize.body },
});
