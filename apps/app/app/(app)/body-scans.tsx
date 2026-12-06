// Your body scans, one drawn over another: the later one filled in, the
// earlier one as a line over it, both life size and standing on the same
// floor, with the measurements side by side. Only ever yours.
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Path } from 'react-native-svg';
import { BODY_SITES, todayLocal, type BodyOutline, type BodySite, type SavedBodyScan } from '@forkbell/shared';
import { Pressable } from '../../components/Tap';
import { BackLink } from '../../components/BackLink';
import { Chip } from '../../components/AmountPicker';
import { ChipRow } from '../../components/ChipRow';
import { Segmented } from '../../components/Segmented';
import { buttons } from '../../lib/buttons';
import { cachedGet, send } from '../../lib/sync';
import { problem } from '../../lib/problem';
import { showToast } from '../../lib/toast';
import { useUnit } from '../../lib/units';
import { lidarSupported } from '../../modules/forkbell-depth';
import { color, radius, space, type } from '../../lib/theme';

const NAMES: Record<BodySite, string> = { chest: 'Chest', waist: 'Waist', hips: 'Hips', thigh: 'Thigh', arm: 'Upper arm' };
const CM_PER_IN = 2.54;
const longDate = (d: string) => {
  const [y, m, day] = d.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: y === Number(todayLocal().slice(0, 4)) ? undefined : 'numeric' });
};

type Runs = [number, number][];
const runsOf = (row: number[]): Runs => Array.from({ length: (row.length - 1) / 2 }, (_, i) => [row[1 + 2 * i]!, row[2 + 2 * i]!]);

/** The shape filled in: one 1 cm strip per stretch of each row, flipped so the feet are at the bottom. */
const fillOf = (o: BodyOutline, top: number) =>
  o.map((row) => runsOf(row).map(([l, r]) => `M${l} ${top - row[0]! - 1}h${r - l}v1.05h${l - r}z`).join('')).join('');

/** Just the edge of the shape, as a line: the sides of each strip, and wherever one row covers what the next doesn't. */
function edgeOf(o: BodyOutline, top: number) {
  const at = new Map(o.map((row) => [row[0]!, runsOf(row)]));
  const covers = (runs: Runs, x: number) => runs.some(([l, r]) => x > l && x < r);
  let d = '';
  for (let h = Math.min(...at.keys()); h <= Math.max(...at.keys()) + 1; h++) {
    const here = at.get(h) ?? [];
    const below = at.get(h - 1) ?? [];
    for (const [l, r] of here) d += `M${l} ${top - h - 1}v1M${r} ${top - h - 1}v1`;
    const xs = [...new Set([...here, ...below].flat())].sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i++) {
      const m = (xs[i]! + xs[i + 1]!) / 2;
      if (covers(here, m) !== covers(below, m)) d += `M${xs[i]} ${top - h}H${xs[i + 1]}`;
    }
  }
  return d;
}

export default function BodyScans() {
  const inches = useUnit().unit === 'lb';
  const [scans, setScans] = useState<SavedBodyScan[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [before, setBefore] = useState<string | null>(null);
  const [after, setAfter] = useState<string | null>(null);
  const [view, setView] = useState<'front' | 'side'>('front');
  const show = (cm: number) => `${Math.round((inches ? cm / CM_PER_IN : cm) * 10) / 10}`;
  const unit = inches ? 'in' : 'cm';

  const load = useCallback(() => {
    cachedGet<{ scans: SavedBodyScan[] }>('/api/body-scans')
      .then((r) => {
        setScans(r.scans);
        setBefore((d) => (d && r.scans.some((x) => x.date === d) ? d : (r.scans[0]?.date ?? null)));
        setAfter((d) => (d && r.scans.some((x) => x.date === d) ? d : (r.scans.at(-1)?.date ?? null)));
      })
      .catch((e) => setError(problem(e)));
  }, []);
  useFocusEffect(load);

  const picked = scans?.find((x) => x.date === after) ?? scans?.at(-1) ?? null;
  const other = scans?.find((x) => x.date === before) ?? null;
  // Two different scans, earlier first; or just the one.
  const earlier = picked && other && other !== picked ? (other.date < picked.date ? other : picked) : null;
  const latest = earlier ? (earlier === other ? picked : other) : picked;
  const pair = [earlier, latest].filter((x): x is SavedBodyScan => !!x);
  const sideToo = pair.length > 0 && pair.every((x) => x.side);
  const outlines = pair.map((x) => (sideToo && view === 'side' ? x.side! : x.front));
  const rows = outlines.flat();
  const top = Math.max(0, ...rows.map((r) => r[0]!)) + 2;
  const half = Math.max(30, ...rows.flatMap((r) => r.slice(1).map(Math.abs))) + 4;

  const remove = async (date: string) => {
    try {
      await send('DELETE', `/api/body-scans/${date}`, undefined, { label: 'delete body scan' });
      showToast('Scan deleted. Its measurements stay on Progress.');
      load();
    } catch (e) {
      setError(problem(e));
    }
  };

  return (
    <SafeAreaView style={s.screen}>
      <ScrollView contentContainerStyle={s.content}>
        <BackLink />
        <Text style={type.pageTitle}>Body scans</Text>
        {error && <Text style={[type.body, { color: color.over }]}>{error}</Text>}

        {scans && !scans.length && (
          <Text style={type.body}>
            {lidarSupported
              ? 'No scans yet. A scan measures you with the LiDAR camera on a tripod, and keeps your outline so you can see one scan over another.'
              : 'No scans yet. Scanning needs the Forkbell app on an iPhone Pro with LiDAR; scans taken there show up here too.'}
          </Text>
        )}

        {lidarSupported && (
          <Pressable onPress={() => router.push('/body-scan')} style={s.primary} accessibilityRole="button">
            <Text style={buttons.filledText}>New scan</Text>
          </Pressable>
        )}

        {latest && (
          <>
            {scans!.length > 1 && (
              <>
                <Text style={s.label}>Before</Text>
                <ChipRow>{scans!.map((x) => <Chip key={x.date} label={longDate(x.date)} on={before === x.date} onPress={() => setBefore(x.date)} />)}</ChipRow>
                <Text style={s.label}>After</Text>
                <ChipRow>{scans!.map((x) => <Chip key={x.date} label={longDate(x.date)} on={after === x.date} onPress={() => setAfter(x.date)} />)}</ChipRow>
              </>
            )}
            {sideToo && <Segmented label="View" value={view} onChange={setView} options={[{ key: 'front', label: 'Front' }, { key: 'side', label: 'Side' }]} />}

            <View
              style={s.card}
              accessible
              accessibilityLabel={earlier ? `Your shape on ${longDate(latest.date)}, with the outline from ${longDate(earlier.date)} drawn over it` : `Your outline on ${longDate(latest.date)}`}
            >
              <Svg width="100%" height={360} viewBox={`${-half} 0 ${half * 2} ${top}`}>
                {/* The later scan filled in, the earlier one as a line over it. */}
                <Path d={fillOf(outlines.at(-1)!, top)} fill={earlier ? color.ironSoft : color.iron} fillOpacity={earlier ? 0.45 : 1} />
                {earlier && <Path d={edgeOf(outlines[0]!, top)} stroke={color.accent} strokeWidth={0.9} strokeLinecap="square" fill="none" />}
              </Svg>
              {earlier && (
                <View style={s.legend}>
                  <View style={s.key}><View style={[s.swatch, s.lineKey]} /><Text style={type.small}>{longDate(earlier.date)}</Text></View>
                  <View style={s.key}><View style={[s.swatch, { backgroundColor: color.ironSoft, opacity: 0.45 }]} /><Text style={type.small}>{longDate(latest.date)}</Text></View>
                </View>
              )}
            </View>

            <View style={s.card}>
              <View style={s.row}>
                <Text style={[type.small, { flex: 1 }]}>{unit}</Text>
                {earlier && <Text style={[type.small, s.cell]}>{longDate(earlier.date)}</Text>}
                <Text style={[type.small, s.cell]}>{longDate(latest.date)}</Text>
                {earlier && <Text style={[type.small, s.cell]}>Change</Text>}
              </View>
              {BODY_SITES.filter((k) => pair.some((x) => x.sites[k] !== undefined)).map((k) => {
                const was = earlier?.sites[k];
                const now = latest.sites[k];
                const diff = was !== undefined && now !== undefined ? now - was : null;
                return (
                  <View key={k} style={[s.row, s.line]}>
                    <Text style={[type.body, { flex: 1 }]}>{NAMES[k]}</Text>
                    {earlier && <Text style={[type.body, type.number, s.cell]}>{was !== undefined ? show(was) : '–'}</Text>}
                    <Text style={[type.body, type.number, s.cell, { fontWeight: '700' }]}>{now !== undefined ? show(now) : '–'}</Text>
                    {earlier && <Text style={[type.body, type.number, s.cell]}>{diff === null ? '–' : `${diff > 0 ? '+' : diff < 0 ? '−' : ''}${show(Math.abs(diff))}`}</Text>}
                  </View>
                );
              })}
            </View>
            <Text style={type.small}>A centimetre or two can be the scan rather than you. Look for the same direction over several scans.</Text>
            <Pressable onPress={() => void remove(latest.date)} style={[buttons.link, { alignSelf: 'flex-start' }]} accessibilityRole="button">
              <Text style={[type.body, { color: color.accent, fontWeight: '700' }]}>Delete the {longDate(latest.date)} scan</Text>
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
  primary: { ...buttons.filled },
  label: { ...type.small, fontWeight: '700' },
  card: { backgroundColor: color.card, borderRadius: radius.card, padding: space(4), gap: space(2) },
  legend: { flexDirection: 'row', justifyContent: 'center', gap: space(4) },
  key: { flexDirection: 'row', alignItems: 'center', gap: space(2) },
  swatch: { width: 14, height: 14, borderRadius: 3 },
  lineKey: { borderWidth: 2, borderColor: color.accent },
  row: { flexDirection: 'row', alignItems: 'center', gap: space(2), minHeight: 40 },
  line: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
  cell: { width: 72, textAlign: 'right' },
});
