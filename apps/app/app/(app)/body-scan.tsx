// Body measurements from a LiDAR scan. The phone on a tripod talks you
// through four poses; measureBody (packages/shared) turns them into chest,
// waist, hips, thigh and arm. You see the numbers, untick any that look off,
// and can type in a tape measurement beside any of them: that's what's saved,
// and the pair teaches later scans your own correction for that spot. Then
// they're saved like tape measurements. No body-fat estimate: a phone
// can't measure that well enough to be worth showing.
import { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { BODY_SITES, bodyOutline, measureBody, preferencesSchema, tapeFactors, todayLocal, withTape, type BodyOutline, type BodyScanResult, type BodySite } from '@forkbell/shared';
import { Pressable } from '../../components/Tap';
import { BackLink } from '../../components/BackLink';
import { buttons } from '../../lib/buttons';
import { put } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { send } from '../../lib/sync';
import { problem } from '../../lib/problem';
import { showToast } from '../../lib/toast';
import { useUnit } from '../../lib/units';
import { captureBody, lidarSupported } from '../../modules/forkbell-depth';
import { color, radius, space, type } from '../../lib/theme';

const NAMES: Record<BodySite, string> = { chest: 'Chest', waist: 'Waist', hips: 'Hips', thigh: 'Thigh (right)', arm: 'Upper arm (right)' };
const CM_PER_IN = 2.54;
const readNumber = (t: string) => {
  const v = Number(t.trim().replace(',', '.'));
  return t.trim() && Number.isFinite(v) && v > 0 ? v : null;
};

export default function BodyScan() {
  const inches = useUnit().unit === 'lb';
  const { me, refreshMe } = useAuth();
  const pairs = preferencesSchema.parse(me?.preferences ?? {}).scanTape;
  const factors = tapeFactors(pairs);
  const [tape, setTape] = useState<Partial<Record<BodySite, string>>>({});
  const [tapeProblem, setTapeProblem] = useState(false);
  const [stage, setStage] = useState<'start' | 'measuring' | 'review'>('start');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<BodyScanResult | null>(null);
  const [outlines, setOutlines] = useState<{ front: BodyOutline; side: BodyOutline | null } | null>(null);
  const [skip, setSkip] = useState<Set<BodySite>>(new Set());
  const [saving, setSaving] = useState(false);
  const show = (cm: number) => `${Math.round((inches ? cm / CM_PER_IN : cm) * 10) / 10} ${inches ? 'in' : 'cm'}`;

  const scan = async () => {
    setError(null);
    try {
      const cap = await captureBody();
      if (!cap) return;
      setStage('measuring');
      // Let the spinner draw before the maths takes the thread.
      await new Promise((r) => setTimeout(r, 50));
      const r = measureBody(cap);
      if (!Object.keys(r.sites).length) throw new Error(r.problems[0] ?? 'Couldn’t measure that one. Try again.');
      setResult(r);
      const side = cap.left[0] ? bodyOutline(cap.left[0]) : [];
      setOutlines({ front: bodyOutline(cap.front[0]!), side: side.length >= 20 ? side : null });
      setSkip(new Set());
      setTape({});
      setStage('review');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setStage('start');
    }
  };

  const sites = BODY_SITES.filter((k) => result?.sites[k]);
  /** The scan's number, with your own correction from earlier tape checks. */
  const scanned = (k: BodySite) => Math.round(result!.sites[k]!.cm * (factors[k] ?? 1) * 10) / 10;
  /** A tape number you typed, in cm; undefined if none, null if it can't be right. */
  const taped = (k: BodySite) => {
    if (!tape[k]?.trim()) return undefined;
    const v = readNumber(tape[k]!);
    const cm = v === null ? null : inches ? v * CM_PER_IN : v;
    return cm !== null && cm >= 5 && cm <= 300 ? Math.round(cm * 10) / 10 : null;
  };
  const save = async () => {
    const kept = sites.filter((k) => !skip.has(k));
    if (kept.some((k) => taped(k) === null)) return setTapeProblem(true);
    setTapeProblem(false);
    setSaving(true);
    try {
      const date = todayLocal();
      const value = (k: BodySite) => taped(k) ?? scanned(k);
      for (const kind of kept) {
        await send('PUT', '/api/progress/measurements', { date, kind, value: value(kind), unit: 'cm' }, { label: `${kind} measurement`, coalesceKey: `measure:${date}:${kind}` });
      }
      // Tape checks teach later scans; the raw scan number is what's compared.
      const checked = kept.filter((k) => taped(k) !== undefined);
      if (checked.length && me) {
        const next = checked.reduce((p, k) => withTape(p, k, result!.sites[k]!.cm, taped(k)!), pairs);
        // Not worth failing the save for: the next checked scan teaches it too.
        await put('/api/me/preferences', { ...preferencesSchema.parse(me.preferences), scanTape: next }).then(refreshMe, () => {});
      }
      // The outlines, for drawing this scan over another one later (Body scans on Progress).
      const sitesKept = Object.fromEntries(kept.map((k) => [k, value(k)]));
      if (outlines && outlines.front.length >= 20) await send('PUT', '/api/body-scans', { date, sites: sitesKept, ...outlines }, { label: 'body scan', coalesceKey: `body-scan:${date}` });
      showToast('Measurements saved');
      router.back();
    } catch (e) {
      setError(problem(e));
      setSaving(false);
    }
  };

  if (!lidarSupported)
    return (
      <SafeAreaView style={s.screen}>
        <View style={s.content}>
          <BackLink />
          <Text style={type.pageTitle}>Body scan</Text>
          <Text style={type.body}>This needs the Forkbell app on an iPhone Pro with LiDAR, in a build that includes it. A tape measure works everywhere: add measurements on Progress.</Text>
        </View>
      </SafeAreaView>
    );

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView contentContainerStyle={s.content}>
        <BackLink />
        <Text style={type.pageTitle}>Body scan</Text>

        {stage === 'start' && (
          <>
            <View style={s.steps}>
              {[
                'Stand the phone upright on a tripod at about waist height, screen facing you, with clear floor about 2 m in front.',
                'Wear fitted clothes, and tie back long hair. Plain wall behind you helps.',
                'Tap Start, then step back and face the phone with your arms a little out from your sides.',
                'The phone tells you when to turn: four still poses, about half a minute.',
              ].map((t, i) => (
                <View key={i} style={s.step}>
                  <Text style={[type.body, type.number, s.num]}>{i + 1}</Text>
                  <Text style={[type.body, { flex: 1 }]}>{t}</Text>
                </View>
              ))}
            </View>
            <Text style={type.small}>Scan at the same time of day, in the same clothes, for numbers you can compare. The pictures stay on your phone; only the measurements and an outline of your shape are kept, and only you can see them.</Text>
            <Pressable onPress={() => void scan()} style={s.primary} accessibilityRole="button">
              <Ionicons name="body-outline" size={22} color={color.chalk} />
              <Text style={buttons.filledText}>Open the camera</Text>
            </Pressable>
          </>
        )}

        {stage === 'measuring' && (
          <View style={s.busy}>
            <ActivityIndicator color={color.ironSoft} />
            <Text style={type.body}>Measuring…</Text>
          </View>
        )}

        {error && <Text style={[type.body, { color: color.over }]} accessibilityLiveRegion="assertive">{error}</Text>}

        {stage === 'review' && result && (
          <>
            <Text style={type.body}>Untick anything that looks wrong. Measured with a tape too? Type it in: the tape number is saved, and later scans learn from the difference.</Text>
            <View style={s.card}>
              {sites.map((k, i) => {
                const m = result.sites[k]!;
                const on = !skip.has(k);
                return (
                  <View key={k} style={[s.row, i > 0 && s.line]}>
                    <Pressable
                      onPress={() => setSkip((x) => { const n = new Set(x); if (on) n.add(k); else n.delete(k); return n; })}
                      style={[s.row, { flex: 1 }]}
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: on }}
                      accessibilityLabel={`${NAMES[k]}, ${show(scanned(k))}, give or take ${show(m.spread)}`}
                    >
                      <Ionicons name={on ? 'checkmark-circle' : 'ellipse-outline'} size={24} color={on ? color.iron : color.ironSoft} />
                      <Text style={[type.body, { flex: 1 }, !on && s.off]}>{NAMES[k]}</Text>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={[type.body, type.number, { fontWeight: '700' }, (!on || taped(k) !== undefined) && s.off]}>{show(scanned(k))}</Text>
                        {m.spread >= 0.5 && <Text style={[type.small, type.number]}>± {show(m.spread)}</Text>}
                      </View>
                    </Pressable>
                    {on && (
                      <TextInput
                        value={tape[k] ?? ''}
                        onChangeText={(v) => setTape((t) => ({ ...t, [k]: v }))}
                        keyboardType="decimal-pad"
                        placeholder="Tape"
                        placeholderTextColor={color.placeholder}
                        style={[s.tape, tapeProblem && taped(k) === null && s.tapeBad]}
                        accessibilityLabel={`${NAMES[k]} by tape measure, in ${inches ? 'inches' : 'cm'}, optional`}
                      />
                    )}
                  </View>
                );
              })}
            </View>
            {tapeProblem && <Text style={[type.small, { color: color.over }]} accessibilityLiveRegion="assertive">Check the tape numbers: they should be in {inches ? 'inches' : 'cm'}.</Text>}
            {result.problems.map((p) => <Text key={p} style={[type.small, { color: color.warnText }]}>{p}</Text>)}
            <Text style={type.small}>
              {Object.keys(factors).length
                ? 'Adjusted by your earlier tape checks. '
                : 'Check a few scans with a tape, at the same spots, and later scans adjust to you. '}
              Watch the trend over weeks rather than any one scan.
            </Text>
            <Pressable onPress={() => void save()} disabled={saving || skip.size === sites.length} style={[s.primary, (saving || skip.size === sites.length) && { opacity: 0.5 }]} accessibilityRole="button">
              <Text style={buttons.filledText}>{saving ? 'Saving…' : 'Save measurements'}</Text>
            </Pressable>
            <Pressable onPress={() => { setStage('start'); setResult(null); }} style={[buttons.link, { alignSelf: 'center' }]} accessibilityRole="button">
              <Text style={[type.body, { color: color.accent, fontWeight: '700' }]}>Scan again</Text>
            </Pressable>
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.chalk },
  content: { padding: space(4), paddingBottom: space(16), gap: space(3), maxWidth: 640, width: '100%', alignSelf: 'center' },
  steps: { gap: space(3) },
  step: { flexDirection: 'row', gap: space(3), alignItems: 'flex-start' },
  num: { width: 20, fontWeight: '800', color: color.ironSoft },
  primary: { ...buttons.filled, flexDirection: 'row', gap: space(2) },
  busy: { alignItems: 'center', gap: space(3), marginVertical: space(6) },
  card: { backgroundColor: color.card, borderRadius: radius.card, paddingHorizontal: space(4) },
  row: { flexDirection: 'row', alignItems: 'center', gap: space(3), minHeight: 56, paddingVertical: space(2) },
  line: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  off: { color: color.ironSoft, textDecorationLine: 'line-through' },
  tape: { ...type.body, width: 72, minHeight: 44, textAlign: 'center', backgroundColor: color.raised, borderRadius: radius.row, color: color.iron },
  tapeBad: { borderWidth: 1, borderColor: color.over },
});
