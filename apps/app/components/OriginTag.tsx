import { Ionicons } from '@expo/vector-icons';
import { Text, View } from 'react-native';
import type { FoodOrigin } from '@forkbell/shared';
import { color, type } from '../lib/theme';

/** Where Bell's numbers came from, worked out on the server from the tools that actually ran. */
export const ORIGIN: Record<FoodOrigin | 'yours', { icon: keyof typeof Ionicons.glyphMap; label: string }> = {
  estimate: { icon: 'help-circle-outline', label: 'Bell’s estimate' },
  web: { icon: 'globe-outline', label: 'From a web search' },
  database: { icon: 'server-outline', label: 'From a food database' },
  label: { icon: 'camera-outline', label: 'From the label' },
  stated: { icon: 'person-outline', label: 'Your number' },
  yours: { icon: 'time-outline', label: 'From your foods' },
};

/** A small icon and words; `short` drops the words for tight rows (the label is still read aloud). */
export function OriginTag({ origin, short }: { origin: FoodOrigin | 'yours'; short?: boolean }) {
  const o = ORIGIN[origin];
  const tint = origin === 'estimate' ? color.warnText : color.ironSoft;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }} accessible accessibilityLabel={o.label}>
      <Ionicons name={o.icon} size={14} color={tint} />
      {!short && <Text style={[type.small, { color: tint, fontWeight: '600' }]}>{o.label}</Text>}
    </View>
  );
}
