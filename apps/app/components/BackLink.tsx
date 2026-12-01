// The back chevron at the top of a page. One component so it sits in the same
// place on every page: hitSlop gives it a 44 pt reach without pushing the title down.
import { type StyleProp, type ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { router } from 'expo-router';
import { Pressable } from './Tap';
import { color } from '../lib/theme';

export function BackLink({ onPress = () => router.back(), style }: { onPress?: () => void; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable onPress={onPress} hitSlop={12} style={[{ alignSelf: 'flex-start', marginLeft: -6 }, style]} accessibilityRole="button" accessibilityLabel="Back">
      <Ionicons name="chevron-back" size={28} color={color.iron} />
    </Pressable>
  );
}
