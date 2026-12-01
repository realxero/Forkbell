import { StyleSheet, Text, View } from 'react-native';
import { Pressable } from './Tap';
import { color, radius, textSize } from '../lib/theme';

/** A small segmented control: one choice from a few, like iOS's. */
export function Segmented<K extends string | number>({ options, value, onChange, label }: { options: { key: K; label: string }[]; value: K; onChange: (k: K) => void; label: string }) {
  return (
    <View style={s.track} accessibilityRole="radiogroup" accessibilityLabel={label}>
      {options.map((o) => {
        const on = o.key === value;
        return (
          <Pressable key={String(o.key)} onPress={() => onChange(o.key)} style={[s.seg, on && s.on]} accessibilityRole="radio" accessibilityState={{ selected: on }}>
            <Text style={[s.text, on && s.textOn]} numberOfLines={1}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const s = StyleSheet.create({
  track: { flexDirection: 'row', backgroundColor: color.raised, borderRadius: radius.pill, padding: 3 },
  seg: { flex: 1, minHeight: 38, paddingHorizontal: 12, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  on: { backgroundColor: color.card, borderWidth: StyleSheet.hairlineWidth, borderColor: color.line },
  text: { fontSize: textSize.control, fontWeight: '600', color: color.ironSoft },
  textOn: { color: color.iron, fontWeight: '700' },
});
