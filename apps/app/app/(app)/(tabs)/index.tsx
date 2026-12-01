import { mealNow, shownMeals } from '../../../lib/meals';
import { OriginTag } from '../../../components/OriginTag';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, RefreshControl, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { useReduceMotion } from '../../../lib/motion';
import { Pressable } from '../../../components/Tap';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { addDays, checkFood, forAmount, mealForTime, mealGlucose, sumEntries, todayLocal, type DiaryDay, type DiaryEntry, type Meal, type MealPlanCell, type SavedMeal, type TargetSuggestion, type WaterDay, entryAmountText, entryName } from '@forkbell/shared';
import { SuggestionsCard } from '../../../components/SuggestionsCard';
import { useAuth } from '../../../lib/auth';
import { canLogFood, useViewing } from '../../../lib/profile';
import { cachedGet, readCache, writeCache } from '../../../lib/sync';
import { api, del, put } from '../../../lib/api';
import { copyDay, eatEntry, logItems, setDayFinished } from '../../../lib/actions';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ComponentProps } from 'react';
import { Ring, ringScale } from '../../../components/Ring';
import { MacroDisplay, macroStyle } from '../../../components/MacroDisplay';
import { EntryMenu, removeWithUndo } from '../../../components/EntryMenu';
import { SwipeRow } from '../../../components/SwipeRow';
import { SelectionBar } from '../../../components/SelectionBar';
import { CalendarSheet } from '../../../components/Calendar';
import { showToast } from '../../../lib/toast';
import { FoodIcon } from '../../../components/FoodIcon';
import { MealQuickActions } from '../../../components/MealQuickActions';
import { StreakCheer } from '../../../components/StreakCheer';
import { WaterCard } from '../../../components/WaterCard';
import { startWidgetRefresh, updateWidget } from '../../../lib/widget';
import { widgetToday } from '@forkbell/shared';
import { glucoseReadings } from '../../../lib/health';
import { getHealthSettings, healthSupported } from '../../../lib/health-sync';
import { MicrosCard } from '../../../components/MicrosCard';
import { FastingCard } from '../../../components/FastingCard';
import { color, radius, space, type, textSize } from '../../../lib/theme';
import { buttons } from '../../../lib/buttons';
import { Check } from '../../../components/Check';
import { FoodSkeleton } from '../../../components/Skeleton';
import { QUICK_BELL_ROOM } from '../../../components/QuickBell';
import { MEAL_NAMES } from '../../../components/AmountPicker';

const MEAL_ICONS: Record<Meal, ComponentProps<typeof Ionicons>['name']> = { breakfast: 'sunny-outline', lunch: 'partly-sunny-outline', dinner: 'moon-outline', snacks: 'cafe-outline', meal5: 'restaurant-outline', meal6: 'nutrition-outline' };

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));


/** "8:10 AM" if it was logged on that day; logged on another day says nothing about when it was eaten. */
function eatenTime(e: DiaryEntry, date: string) {
  const t = e.loggedAt ? Date.parse(e.loggedAt) : NaN;
  return Number.isFinite(t) && todayLocal(new Date(t)) === date ? new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
}
const byTime = (a: DiaryEntry, b: DiaryEntry) => (a.loggedAt ?? '').localeCompare(b.loggedAt ?? '');

function dayLabel(date: string) {
  const today = todayLocal();
  if (date === today) return 'Today';
  if (date === addDays(today, -1)) return 'Yesterday';
  if (date === addDays(today, 1)) return 'Tomorrow';
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}

export default function Diary() {
  const { me, refreshMe } = useAuth();
  const net = !!me?.preferences.netCarbs;
  const viewing = useViewing();
  // Someone else's diary is read-only unless they allowed "Log food for me".
  const canWrite = canLogFood(viewing);
  const { fontScale } = useWindowDimensions();
  const [date, setDate] = useState(todayLocal());
  // Opened on a particular day (a day in Progress → Days logged).
  const opened = useLocalSearchParams<{ date?: string }>().date;
  useEffect(() => {
    if (opened && /^\d{4}-\d{2}-\d{2}$/.test(opened)) setDate(opened);
  }, [opened]);
  const [day, setDay] = useState<DiaryDay | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  // Photo logging goes through Bell, so the Photo chip only shows when Bell is set up.
  const [bell, setBell] = useState(false);
  useEffect(() => {
    api<{ enabled: boolean }>('/api/bell/status').then((r) => setBell(r.enabled), () => setBell(false));
  }, []);

  // Only the latest load counts: tapping through days on a slow connection must not
  // leave an older day's numbers under a newer day's title.
  const latest = useRef(0);
  // Whose data `day` is (null: yours), so a goal is only celebrated on your own day.
  const dayOwner = useRef<string | null>(null);
  const load = useCallback(async () => {
    const mine = ++latest.current;
    const owner = viewing?.id ?? null;
    try {
      const d = await cachedGet<DiaryDay>(`/api/diary/${date}`);
      if (mine !== latest.current) return;
      dayOwner.current = owner;
      setDay(d);
      setLoadError(null);
    } catch (e) {
      if (mine === latest.current) setLoadError(message(e));
    }
  }, [date, viewing]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load]),
  );

  // The weekly meal plan (yours, or from a food coach) and any targets a coach suggests.
  const [plan, setPlan] = useState<MealPlanCell[]>([]);
  const [savedMeals, setSavedMeals] = useState<SavedMeal[]>([]);
  const [suggestion, setSuggestion] = useState<TargetSuggestion | null>(null);
  useFocusEffect(
    useCallback(() => {
      // A failed load keeps what's on screen (offline with nothing saved yet is normal); anything else is logged.
      const quiet = (what: string) => (e: unknown) => console.warn(`Couldn't load ${what}`, e);
      cachedGet<{ cells: MealPlanCell[] }>('/api/plans/meal-plan').then((r) => setPlan(r.cells), quiet('the meal plan'));
      cachedGet<{ meals: SavedMeal[] }>('/api/meals').then((r) => setSavedMeals(r.meals), quiet('saved meals'));
      if (!viewing) cachedGet<{ suggestion: TargetSuggestion | null }>('/api/plans/coach-targets').then((r) => setSuggestion(r.suggestion), quiet('suggested targets'));
    }, [viewing]),
  );
  const weekday = new Date(`${date}T12:00:00`).getDay();
  const planFor = (meal: Meal) => plan.find((c) => c.weekday === weekday && c.meal === meal);
  const foodCoach = Boolean(viewing?.permissions?.includes('food_plan'));
  /** meals being logged from the plan, so a second tap can't log them twice */
  const [logging, setLogging] = useState<Meal | null>(null);
  const answerSuggestion = async (apply: boolean) => {
    const g = suggestion!;
    setSuggestion(null);
    try {
      if (apply) {
        await put('/api/me/goals', { kcal: g.kcal, protein: g.protein, carbs: g.carbs, fat: g.fat });
        await refreshMe();
      }
      await del('/api/plans/coach-targets');
      if (apply) showToast(`Goals set to ${g.kcal.toLocaleString()} kcal`);
      void load();
    } catch (e) {
      setSuggestion(g);
      showToast(`Couldn’t ${apply ? 'apply' : 'dismiss'} it: ${message(e)}`);
    }
  };

  // The quick ways to add (scan, quick add, photo, weigh) show on one meal at a time:
  // the meal for this time of day when you're on today, otherwise the one you open.
  const isToday = date === todayLocal();
  const [openMeal, setOpenMeal] = useState<Meal | null>(null);
  useEffect(() => {
    setOpenMeal(isToday ? mealNow(mealForTime(new Date(), me?.timeZone)) : null);
  }, [date, isToday, me?.timeZone]);

  const [calendar, setCalendar] = useState(false);
  const [pickDay, setPickDay] = useState(date);
  const [menu, setMenu] = useState<DiaryEntry | null>(null);
  /** ids picked in select mode; null when not selecting */
  const [selected, setSelected] = useState<string[] | null>(null);
  const toggle = (id: string) => setSelected((s) => (s ? (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]) : [id]));

  /** Copy all of another day's food into this one (from the calendar). */
  const copyWholeDay = async (from: string) => {
    setCalendar(false);
    setNotice(null);
    try {
      const copied = await copyDay(from, date);
      if (!copied) setNotice(`Nothing was logged on ${dayLabel(from).toLowerCase()}.`);
      else showToast(`Copied ${copied} ${copied === 1 ? 'food' : 'foods'} from ${dayLabel(from).toLowerCase()}`);
      await load();
    } catch (e) {
      showToast(`Couldn’t copy that day: ${message(e)}`);
    }
  };

  // A small celebration the first time a goal is reached on a day.
  useEffect(() => {
    if (!day || viewing || dayOwner.current !== null) return;
    const key = `device:celebrated:${day.date}`;
    const done = readCache<string[]>(key) ?? [];
    const hit = (['protein'] as const).filter((m) => day.goals[m] && day.totals[m] >= day.goals[m]! && !done.includes(m));
    if (hit.length) {
      writeCache(key, [...done, ...hit]);
      showToast(`Protein goal hit: ${Math.round(day.totals.protein)} g`, { tone: 'celebrate' });
    }
  }, [day, viewing]);

  // Exercise adds to the goal when that's turned on (only activity above a usual day).
  const bonus = day?.goals.kcal ? day.bonus?.kcal ?? 0 : 0;
  const goal = day?.goals.kcal != null ? day.goals.kcal + bonus : null;
  const eaten = day?.totals.kcal ?? 0;
  // Glucose from Apple Health or Health Connect (a CGM or meter), shown under each meal.
  const [glucose, setGlucose] = useState<{ at: number; mgdl: number }[]>([]);
  useEffect(() => {
    setGlucose([]);
    if (!healthSupported || viewing || !getHealthSettings().connected) return;
    void glucoseReadings(date).then(setGlucose);
  }, [date, viewing, day]);
  // ponytail: a meal's time is when its first entry was logged; logging late shifts the window.
  const glucoseFor = (entries: DiaryEntry[]) => {
    const times = entries.map((e) => (e.loggedAt ? Date.parse(e.loggedAt) : NaN)).filter((t) => Number.isFinite(t) && todayLocal(new Date(t)) === date);
    return glucose.length && times.length ? mealGlucose(glucose, Math.min(...times)) : null;
  };

  // Your own today goes to the home screen widget (iPhone).
  useEffect(() => {
    if (!day || viewing || date !== todayLocal()) return;
    if (!me) return;
    updateWidget(widgetToday(day, me, readCache<WaterDay>(`/api/wellbeing/water/${date}`)));
    startWidgetRefresh();
  }, [day, viewing, date, me]);
  const left = goal !== null ? goal - eaten : null;
  const ringLabel =
    left === null
      ? `${eaten.toLocaleString()} calories eaten. No calorie goal set.`
      : left >= 0
        ? `${left.toLocaleString()} calories left of ${goal!.toLocaleString()}`
        : `${Math.abs(left).toLocaleString()} calories over your goal of ${goal!.toLocaleString()}`;
  // At large text sizes the ring grows with the words in it, and the stats move under it.
  const stacked = fontScale > 1.3;
  // Bars stand beside the ring; the other styles sit in a row beneath it.
  const style = macroStyle();
  const barsBeside = style === 'bars';
  // The summary follows you: once it scrolls away, a slim bar keeps kcal left in view.
  const still = useReduceMotion();
  const [summaryEnd, setSummaryEnd] = useState(0);
  const [compact, setCompact] = useState(false);
  const compactShown = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (still) compactShown.setValue(compact ? 1 : 0);
    else Animated.timing(compactShown, { toValue: compact ? 1 : 0, duration: 180, useNativeDriver: true }).start();
  }, [compact, still, compactShown]);
  const now = new Date();

  return (
    <SafeAreaView style={s.screen} edges={['top']}>
      <View style={s.dateBar}>
        <Pressable
          onPress={() => { setPickDay(date); setCalendar(true); }}
          accessibilityRole="button"
          accessibilityLabel={`${dayLabel(date)}. Open the calendar`}
          style={s.dateButton}
        >
          <View style={{ flexShrink: 1 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space(1) }}>
              <Text style={[type.pageTitle, { flexShrink: 1 }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{dayLabel(date)}</Text>
              <Ionicons name="chevron-down" size={20} color={color.ironSoft} />
            </View>
            {['Today', 'Yesterday', 'Tomorrow'].includes(dayLabel(date)) && (
              <Text style={type.small}>{new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}</Text>
            )}
          </View>
        </Pressable>
        <View style={s.arrows}>
          <Pressable onPress={() => setDate(addDays(date, -1))} style={s.arrow} accessibilityRole="button" accessibilityLabel="Previous day">
            <Ionicons name="chevron-back" size={24} color={color.iron} />
          </Pressable>
          <Pressable onPress={() => setDate(addDays(date, 1))} style={s.arrow} accessibilityRole="button" accessibilityLabel="Next day">
            <Ionicons name="chevron-forward" size={24} color={color.iron} />
          </Pressable>
        </View>
      </View>

      <View style={{ flex: 1 }}>
      {day && (
        <Animated.View
          pointerEvents="none"
          importantForAccessibility="no-hide-descendants"
          accessibilityElementsHidden
          style={[s.slimWrap, { opacity: compactShown, transform: [{ translateY: compactShown.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }] }]}
        >
          <View style={s.slim}>
            <Ring value={eaten} goal={goal} size={28} stroke={4} tint={color.iron} />
            <Text style={[type.body, type.number, { fontWeight: '800', flex: 1 }, left !== null && left < 0 && { color: color.over }]} numberOfLines={1}>
              {left !== null ? `${Math.abs(left).toLocaleString()} kcal ${left >= 0 ? 'left' : 'over'}` : `${eaten.toLocaleString()} kcal`}
            </Text>
            {([['protein', color.protein], ['carbs', color.carbs], ['fat', color.fat]] as const).map(([m, tint]) => {
              const g = day.goals[m];
              const v = m === 'carbs' && net ? Math.max(0, day.totals.carbs - day.totals.fiber) : day.totals[m];
              const over = g ? v > g * 1.02 : false;
              return (
                <View key={m} style={s.slimBar}>
                  <View style={{ width: `${g ? Math.min(100, (v / g) * 100) : 0}%`, height: '100%', borderRadius: radius.pill, backgroundColor: over ? color.over : tint }} />
                </View>
              );
            })}
          </View>
        </Animated.View>
      )}
      <ScrollView
        scrollEventThrottle={32}
        onScroll={(e) => {
          const past = summaryEnd > 0 && e.nativeEvent.contentOffset.y > summaryEnd;
          if (past !== compact) setCompact(past);
        }}
        contentContainerStyle={s.content}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false); }} />}
      >
        {loadError && (
          <View style={s.problem} accessibilityLiveRegion="polite">
            <Ionicons name="cloud-offline-outline" size={22} color={color.over} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[type.body, { fontWeight: '700' }]}>Couldn’t load {dayLabel(date).toLowerCase()}</Text>
              <Text style={type.small}>{loadError}</Text>
            </View>
            <Pressable onPress={() => void load()} style={s.retry} accessibilityRole="button">
              <Text style={buttons.smallText}>Retry</Text>
            </Pressable>
          </View>
        )}
        <StreakCheer enabled={!viewing && isToday} tick={(day?.totals.kcal ?? 0) > 0 ? 1 : 0} />
        {notice && <Text style={type.small}>{notice}</Text>}
        {!day && !loadError && <FoodSkeleton />}

        {day && (
          <>
            {/* The day at a glance: calories in the ring, macros the way you chose to see them. */}
            <View style={s.summary} onLayout={(e) => setSummaryEnd(e.nativeEvent.layout.y + e.nativeEvent.layout.height - 24)}>
              <View style={[s.summaryTop, (stacked || !barsBeside) && s.summaryStacked]}>
                <Ring value={eaten} goal={goal} size={132 * ringScale(fontScale)} stroke={13} tint={color.iron} label={ringLabel}>
                  <Text style={[s.ringNumber, type.number, left !== null && left < 0 && { color: color.over }]}>
                    {left !== null ? Math.abs(left).toLocaleString() : eaten.toLocaleString()}
                  </Text>
                  <Text style={type.small}>{left === null ? 'kcal eaten' : left >= 0 ? 'kcal left' : 'kcal over'}</Text>
                  {goal !== null && (
                    <Text style={[type.small, type.number, { fontSize: textSize.caption }]}>
                      {eaten.toLocaleString()} of {goal.toLocaleString()}{bonus > 0 ? ` (+${bonus})` : ''}
                    </Text>
                  )}
                </Ring>
                {barsBeside && !stacked && (
                  <View style={{ flex: 1 }}>
                    <MacroDisplay protein={day.totals.protein} carbs={net ? Math.max(0, day.totals.carbs - day.totals.fiber) : day.totals.carbs} fat={day.totals.fat} goals={day.goals} style={style} netCarbs={net} />
                  </View>
                )}
              </View>
              {goal === null && <Text style={type.small}>Set a calorie goal in Settings → Goals and targets to see what’s left.</Text>}
              {(!barsBeside || stacked) && (
                <View style={s.macros}>
                  <MacroDisplay protein={day.totals.protein} carbs={net ? Math.max(0, day.totals.carbs - day.totals.fiber) : day.totals.carbs} fat={day.totals.fat} goals={day.goals} style={style} netCarbs={net} />
                </View>
              )}
            </View>

            {/* Water is logged more often than any meal, so it sits right under the summary. */}
            {date <= todayLocal() && <WaterCard date={date} readOnly={Boolean(viewing)} />}
            {isToday && <FastingCard readOnly={Boolean(viewing)} />}

            {!canWrite && viewing && (
              <View style={s.readOnly}>
                <Ionicons name="eye-outline" size={18} color={color.ironSoft} />
                <Text style={[type.small, { flex: 1 }]}>You can see {viewing.name}’s food. Only {viewing.name} can add or change it.</Text>
              </View>
            )}

            {!viewing && suggestion && (
              <View style={s.suggestion} accessibilityLiveRegion="polite">
                <Text style={[type.body, { fontWeight: '700' }]}>{suggestion.fromCoach ? 'Your coach suggests new targets' : 'Suggested targets'}</Text>
                <Text style={[type.body, type.number]}>
                  {suggestion.kcal.toLocaleString()} kcal
                  {[suggestion.protein && `${suggestion.protein} g protein`, suggestion.carbs && `${suggestion.carbs} g carbs`, suggestion.fat && `${suggestion.fat} g fat`].filter(Boolean).map((x) => ` · ${x}`).join('')}
                </Text>
                {suggestion.note && <Text style={type.small}>{suggestion.note}</Text>}
                <View style={{ flexDirection: 'row', gap: space(2) }}>
                  <Pressable onPress={() => void answerSuggestion(true)} style={s.finishButton} accessibilityRole="button"><Text style={s.finishButtonText}>Use these</Text></Pressable>
                  <Pressable onPress={() => void answerSuggestion(false)} style={s.quietButton} accessibilityRole="button"><Text style={buttons.quietText}>Not now</Text></Pressable>
                </View>
              </View>
            )}

            {/* The day as a timeline: each meal at the time you ate it, a Now line, planned food greyed after it. */}
            <View>
              {(() => {
                const meals = shownMeals();
                const lastEaten = meals.reduce((at, m, i) => (day.entries.some((e) => e.meal === m) ? i : at), -1);
                const nowAt = isToday ? lastEaten + 1 : -1;
                const nowLine = (
                  <View key="now" style={s.nowRow} accessible accessibilityLabel={`Now, ${now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`}>
                    <Text style={[s.gutterText, { color: color.iron, fontWeight: '800' }]}>Now</Text>
                    <View style={s.nowDot} />
                    <View style={s.nowLine} />
                  </View>
                );
                return meals.flatMap((meal, i) => {
              const entries = day.entries.filter((e) => e.meal === meal).sort(byTime);
              const plannedHere = (day.planned ?? []).filter((e) => e.meal === meal);
              const kcal = sumEntries(entries).kcal;
              const open = canWrite && openMeal === meal;
              const first = entries.map((e) => eatenTime(e, date)).find(Boolean) ?? null;
              const planNote = planFor(meal);
              const glucoseNote = glucoseFor(entries);
              const hasBody = entries.length > 0 || plannedHere.length > 0 || open || Boolean(planNote) || Boolean(glucoseNote);
              const section = (
                <View key={meal} style={s.section}>
                  {!stacked && (
                    <View style={s.gutter}>
                      <View style={s.rail} />
                      {first ? (
                        <View style={s.gutterTime}>
                          {/* "8:10" over "AM", so the time fits the gutter; 24-hour times are one line. */}
                          <Text style={[s.gutterText, type.number]}>{first.split(' ')[0]}</Text>
                          {first.includes(' ') && <Text style={[s.gutterText, { fontWeight: '600' }]}>{first.split(' ').slice(1).join(' ')}</Text>}
                        </View>
                      ) : (
                        <View style={s.gutterIcon}><Ionicons name={MEAL_ICONS[meal]} size={16} color={color.ironSoft} /></View>
                      )}
                    </View>
                  )}
                  <View style={{ flex: 1, gap: space(2) }}>
                  <View style={s.mealHead}>
                    <Text style={[type.heading, { flex: 1 }]} numberOfLines={1}>{MEAL_NAMES[meal]}</Text>
                    {kcal > 0 && <Text style={[type.small, type.number, { fontWeight: '700' }]}>{kcal} kcal</Text>}
                    {canWrite && (
                      <>
                        <Pressable
                          onPress={() => setOpenMeal(open ? null : meal)}
                          style={s.more}
                          accessibilityRole="button"
                          accessibilityLabel={`More ways to add to ${MEAL_NAMES[meal]}`}
                          accessibilityState={{ expanded: open }}
                        >
                          <Ionicons name="ellipsis-horizontal" size={20} color={open ? color.iron : color.ironSoft} />
                        </Pressable>
                        <Pressable onPress={() => router.push({ pathname: '/add', params: { meal, date } })} style={s.addTap} accessibilityRole="button" accessibilityLabel={`Add food to ${MEAL_NAMES[meal]}`}>
                          <View style={s.addRound}>
                            <Ionicons name="add" size={20} color={color.chalk} />
                          </View>
                        </Pressable>
                      </>
                    )}
                  </View>
                  {hasBody && (
                  <View style={s.meal}>
                  {glucoseNote && (
                    <Text style={[type.small, s.note]} accessibilityLabel={`Glucose ${glucoseNote.before !== null ? `${glucoseNote.before} before, ` : ''}peak ${glucoseNote.peak} milligrams per decilitre in the 2 hours after`}>
                      Glucose {glucoseNote.before !== null ? `${glucoseNote.before} → ` : ''}peak {glucoseNote.peak} mg/dL in the 2 h after
                    </Text>
                  )}
                  {(() => {
                    // This weekday's plan for the meal, from your meal plan or your coach's.
                    const planned = planNote;
                    if (!planned) return null;
                    const saved = planned.savedMealId ? savedMeals.find((m) => m.id === planned.savedMealId) : undefined;
                    return (
                      <View style={s.planned}>
                        <Ionicons name="clipboard-outline" size={16} color={color.ironSoft} />
                        <Text style={[type.small, { flex: 1 }]}>
                          Planned{planned.fromCoach ? ' by your coach' : ''}: {[planned.note, saved?.name].filter(Boolean).join(' · ')}
                        </Text>
                        {saved && canWrite && (
                          <Pressable disabled={logging === meal} onPress={() => { setLogging(meal); void logItems(date, meal, saved.items).catch((e) => showToast(`Couldn’t log ${saved.name}: ${message(e)}`)).finally(() => { setLogging(null); void load(); }); }} style={s.finishLink} accessibilityRole="button" accessibilityLabel={`Log ${saved.name}`}>
                            <Text style={s.link}>Log it</Text>
                          </Pressable>
                        )}
                      </View>
                    );
                  })()}
                  {entries.map((e, j) => {
                    const n = forAmount(e.food.per100, e.grams);
                    const at = eatenTime(e, date);
                    // Name-based allergy and diet flags, so a mistake is easy to spot.
                    const flags = me ? checkFood(`${e.food.name} ${e.food.brand ?? ''}`, me.preferences).reasons.filter((r) => r.startsWith('may contain') || r.startsWith('not ') || r.startsWith('on your avoid')) : [];
                    return (
                      <SwipeRow
                        key={e.id}
                        left={canWrite ? { label: 'Copy', icon: 'copy-outline', tint: color.accent, run: () => setMenu(e) } : undefined}
                        right={canWrite ? { label: 'Remove', icon: 'trash-outline', tint: color.over, run: () => void removeWithUndo(e, load) } : undefined}
                      >
                        <Pressable
                          disabled={!canWrite}
                          onPress={() => (selected ? toggle(e.id) : router.push({ pathname: '/edit', params: { id: e.id } }))}
                          onLongPress={() => (selected ? toggle(e.id) : setMenu(e))}
                          accessibilityState={selected ? { checked: selected.includes(e.id) } : undefined}
                          delayLongPress={350}
                          style={({ pressed }) => [s.entry, j > 0 && s.entrySep, pressed && { opacity: 0.7 }]}
                          accessibilityHint={canWrite ? 'Tap to change it or when you ate it. Swipe or hold to copy or remove it.' : undefined}
                        >
                          {selected ? (
                            <View style={[s.check, selected.includes(e.id) && s.checkOn]}>
                              <Check on={selected.includes(e.id)} tint={color.onAccent} />
                            </View>
                          ) : (
                            <FoodIcon name={e.food.name} brand={e.food.brand} size={36} />
                          )}
                          <View style={{ flex: 1 }}>
                            <Text style={type.body} numberOfLines={1}>{entryName(e)}</Text>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                              {e.food.origin && <OriginTag origin={e.food.origin} short />}
                              <Text style={[type.small, type.number, { flexShrink: 1 }]} numberOfLines={1}>
                                {at ? `${at} · ` : ''}{e.food.brand ? `${e.food.brand} · ` : ''}{entryAmountText(e, me?.weightUnit ?? 'lb')} · {n.protein} g protein
                              </Text>
                            </View>
                            {flags.length > 0 && (
                              <View style={s.flagRow}>
                                <Ionicons name="warning-outline" size={13} color={color.warnText} />
                                <Text style={s.flag}>{flags.join(' · ')} (by name)</Text>
                              </View>
                            )}
                          </View>
                          <Text style={[type.body, type.number, { fontWeight: '700' }]}>{n.kcal}</Text>
                        </Pressable>
                      </SwipeRow>
                    );
                  })}
                  {plannedHere.map((e, j) => {
                    // Planned, not eaten: greyed out and left out of every total until tapped.
                    const n = forAmount(e.food.per100, e.grams);
                    return (
                      <SwipeRow key={e.id} right={canWrite ? { label: 'Remove', icon: 'trash-outline', tint: color.over, run: () => void removeWithUndo(e, load) } : undefined}>
                        <View style={[s.entry, (entries.length > 0 || j > 0) && s.entrySep]}>
                          <Pressable
                            disabled={!canWrite}
                            onPress={() =>
                              void eatEntry(e).then(() => {
                                showToast(`${entryName(e)} eaten at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`, { action: { label: 'Change time', run: () => router.push({ pathname: '/edit', params: { id: e.id } }) } });
                                void load();
                              })
                            }
                            style={s.eatTap}
                            accessibilityRole="button"
                            accessibilityLabel={`I ate ${entryName(e)}`}
                            accessibilityHint="Counts it toward today, eaten now"
                          >
                            <View style={s.eatCircle} />
                          </Pressable>
                          <Pressable
                            disabled={!canWrite}
                            onPress={() => router.push({ pathname: '/edit', params: { id: e.id } })}
                            style={({ pressed }) => [{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: space(3), opacity: pressed ? 0.35 : 0.5 }]}
                            accessibilityLabel={`${entryName(e)}, planned, ${n.kcal} calories`}
                            accessibilityHint="Tap to change it"
                          >
                            <View style={{ flex: 1 }}>
                              <Text style={type.body} numberOfLines={1}>{entryName(e)}</Text>
                              <Text style={type.small} numberOfLines={1}>Planned · {entryAmountText(e, me?.weightUnit ?? 'lb')}</Text>
                            </View>
                            <Text style={[type.body, type.number]}>{n.kcal}</Text>
                          </Pressable>
                        </View>
                      </SwipeRow>
                    );
                  })}
                  {open && <View style={s.note}><MealQuickActions date={date} meal={meal} bell={bell} onChanged={load} /></View>}
                  </View>
                  )}
                  </View>
                </View>
              );
                  return i === nowAt && !stacked ? [nowLine, section] : [section];
                }).concat(nowAt === meals.length && !stacked ? [nowLine] : []);
              })()}
            </View>

            {/* Planning and ideas come after the meals, so logging is the first thing on the screen. */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: space(4) }}>
              {!viewing && date >= todayLocal() && (
                <Pressable onPress={() => router.push({ pathname: '/plan', params: { date } })} style={s.planLink} accessibilityRole="link">
                  <Text style={s.link}>Plan {isToday ? 'the rest of today' : 'this day'} ›</Text>
                </Pressable>
              )}
              {(!viewing || foodCoach) && (
                <Pressable onPress={() => router.push('/meal-plan')} style={s.planLink} accessibilityRole="link">
                  <Text style={s.link}>Meal plan ›</Text>
                </Pressable>
              )}
            </View>
            {!viewing && <SuggestionsCard day={day} onChanged={load} />}
            {day.entries.length > 0 && <MicrosCard entries={day.entries} fiber={day.totals.fiber} />}

            {canWrite && day.entries.length > 0 && date <= todayLocal() && (
              <FinishDay
                date={date}
                finished={Boolean(day.complete)}
                onChange={async (finished) => {
                  setDay({ ...day, complete: finished });
                  try {
                    await setDayFinished(date, finished);
                    if (finished) showToast(isToday ? 'Today’s finished. Nice logging.' : 'Day finished.', { tone: 'celebrate', action: { label: 'Undo', run: () => { setDay((d) => d && { ...d, complete: false }); void setDayFinished(date, false); } } });
                  } catch (e) {
                    setDay({ ...day, complete: !finished });
                    showToast(`Couldn’t ${finished ? 'finish' : 'reopen'} the day: ${message(e)}`);
                  }
                }}
              />
            )}
          </>
        )}
      </ScrollView>
      </View>
      <EntryMenu entry={menu} onClose={() => setMenu(null)} onChanged={load} onSelect={viewing ? undefined : (e) => setSelected([e.id])} />
      {selected && day && (
        <SelectionBar entries={day.entries.filter((e) => selected.includes(e.id))} onDone={() => setSelected(null)} onChanged={load} />
      )}
      <CalendarSheet
        visible={calendar}
        selected={pickDay}
        onPick={setPickDay}
        onClose={() => setCalendar(false)}
        footer={
          <View style={{ gap: space(2) }}>
            <Pressable onPress={() => { setDate(pickDay); setCalendar(false); }} style={s.sheetButton} accessibilityRole="button">
              <Text style={s.sheetButtonText}>Go to {dayLabel(pickDay).toLowerCase()}</Text>
            </Pressable>
            {pickDay !== date && !viewing && (
              <Pressable onPress={() => copyWholeDay(pickDay)} style={{ alignItems: 'center', padding: space(2), minHeight: 44, justifyContent: 'center' }} accessibilityRole="button">
                <Text style={s.link}>Copy {dayLabel(pickDay).toLowerCase()}’s food into {dayLabel(date).toLowerCase()}</Text>
              </Pressable>
            )}
          </View>
        }
      />
    </SafeAreaView>
  );
}

/**
 * Marking a day finished tells Forkbell everything eaten is logged, so the
 * daily-burn estimate can trust it and the calendar can show it as complete.
 */
function FinishDay({ date, finished, onChange }: { date: string; finished: boolean; onChange: (finished: boolean) => void }) {
  const today = date === todayLocal();
  if (finished)
    return (
      <View style={[s.finish, s.finished]} accessibilityLiveRegion="polite">
        <Ionicons name="checkmark-circle" size={24} color={color.iron} />
        <Text style={[type.body, { flex: 1, fontWeight: '700' }]}>{today ? 'Today is finished' : 'This day is finished'}</Text>
        <Pressable onPress={() => onChange(false)} hitSlop={10} style={s.finishLink} accessibilityRole="button" accessibilityLabel="Reopen this day">
          <Text style={s.link}>Reopen</Text>
        </Pressable>
      </View>
    );
  return (
    <View style={s.finish}>
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.body, { fontWeight: '700' }]}>{today ? 'Done eating for today?' : 'Is this day fully logged?'}</Text>
        <Text style={type.small}>Finished days make your daily-burn estimate more accurate.</Text>
      </View>
      <Pressable onPress={() => onChange(true)} style={s.finishButton} accessibilityRole="button">
        <Text style={s.finishButtonText}>{today ? 'Finish today' : 'Finish day'}</Text>
      </Pressable>
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.chalk },
  dateBar: { flexDirection: 'row', alignItems: 'center', gap: space(2), paddingLeft: space(4), paddingRight: space(2), paddingTop: space(2), paddingBottom: space(1), maxWidth: 640, width: '100%', alignSelf: 'center' },
  dateButton: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space(1), minHeight: 44 },
  arrows: { flexDirection: 'row' },
  arrow: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  content: { padding: space(4), paddingBottom: QUICK_BELL_ROOM, gap: space(4), maxWidth: 640, width: '100%', alignSelf: 'center' },
  problem: { flexDirection: 'row', alignItems: 'center', gap: space(3), backgroundColor: color.dangerBg, borderRadius: radius.card, padding: space(4) },
  retry: { ...buttons.small, minHeight: 44 },
  summary: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(4) },
  summaryTop: { flexDirection: 'row', alignItems: 'center', gap: space(5) },
  summaryStacked: { flexDirection: 'column', alignItems: 'center' },
  ringNumber: { fontSize: textSize.large, fontWeight: '800', letterSpacing: -0.5, color: color.iron },
  macros: { paddingTop: space(3), borderTopWidth: 1, borderTopColor: color.line },
  readOnly: { flexDirection: 'row', alignItems: 'center', gap: space(2), paddingHorizontal: space(1) },
  planLink: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  planned: { flexDirection: 'row', alignItems: 'center', gap: space(2), backgroundColor: color.raised, borderRadius: radius.input, margin: space(3), paddingHorizontal: space(3), paddingVertical: space(2), minHeight: 44 },
  suggestion: { backgroundColor: color.infoBg, borderRadius: radius.card, padding: space(4), gap: space(2) },
  quietButton: { ...buttons.quiet, minHeight: 44 },
  link: { color: color.accent, fontWeight: '700', fontSize: textSize.body },
  meal: { backgroundColor: color.card, borderRadius: radius.card, overflow: 'hidden' },
  mealHead: { flexDirection: 'row', alignItems: 'center', gap: space(1), minHeight: 44, paddingLeft: space(1) },
  section: { flexDirection: 'row', paddingBottom: space(5) },
  gutter: { width: 48, alignItems: 'flex-start' },
  rail: { position: 'absolute', left: 6, top: 0, bottom: -space(5), width: 1, backgroundColor: color.line },
  gutterTime: { backgroundColor: color.chalk, paddingVertical: 3, marginTop: 10 },
  gutterText: { fontSize: textSize.caption, fontWeight: '700', color: color.ironSoft, lineHeight: 14 },
  gutterIcon: { backgroundColor: color.chalk, paddingVertical: 4, marginTop: 10 },
  nowRow: { flexDirection: 'row', alignItems: 'center', marginTop: -space(2), marginBottom: space(3) },
  nowDot: { width: 7, height: 7, borderRadius: radius.pill, backgroundColor: color.iron, marginLeft: space(2) },
  nowLine: { flex: 1, height: 1.5, backgroundColor: color.iron },
  note: { paddingHorizontal: space(4), paddingVertical: space(3) },
  slimWrap: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 2, alignItems: 'center' },
  slim: { flexDirection: 'row', alignItems: 'center', gap: space(2), width: '100%', maxWidth: 640, paddingHorizontal: space(4), paddingVertical: space(2), backgroundColor: color.card, borderBottomWidth: 1, borderBottomColor: color.line },
  slimBar: { width: 28, height: 5, borderRadius: radius.pill, backgroundColor: color.track, overflow: 'hidden' },
  more: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  addTap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  addRound: { width: 30, height: 30, borderRadius: radius.pill, backgroundColor: color.iron, alignItems: 'center', justifyContent: 'center' },
  entry: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingVertical: space(2), paddingHorizontal: space(4), minHeight: 56, backgroundColor: color.card },
  entrySep: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  check: { width: 38, height: 38, borderRadius: radius.pill, borderWidth: 2, borderColor: color.line, alignItems: 'center', justifyContent: 'center' },
  eatTap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginLeft: -3 },
  eatCircle: { width: 26, height: 26, borderRadius: radius.pill, borderWidth: 2, borderStyle: 'dashed', borderColor: color.ironSoft },
  checkOn: { backgroundColor: color.accent, borderColor: color.accent },
  flagRow: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 2 },
  flag: { flex: 1, fontSize: textSize.label, color: color.warnText, fontWeight: '600' },
  finish: { flexDirection: 'row', alignItems: 'center', gap: space(3), backgroundColor: color.card, borderRadius: radius.card, padding: space(4) },
  finished: { backgroundColor: color.infoBg, borderColor: color.infoBg },
  finishButton: { ...buttons.small, minHeight: 44 },
  finishButtonText: buttons.smallText,
  finishLink: { minHeight: 44, justifyContent: 'center' },
  sheetButton: buttons.filled,
  sheetButtonText: buttons.filledText,
});
