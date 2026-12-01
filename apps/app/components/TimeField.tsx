// A time of day, picked with the phone's own control (iOS compact picker, Android clock dialog).
import { useState } from 'react';
import { Platform, Text } from 'react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Pressable } from './Tap';
import { color, radius, space, type } from '../lib/theme';

export function TimeField({ value, onChange, label }: { value: Date; onChange: (d: Date) => void; label: string }) {
  const [open, setOpen] = useState(false);
  if (Platform.OS === 'ios')
    return <DateTimePicker value={value} mode="time" display="compact" onChange={(_, d) => d && onChange(d)} accessibilityLabel={label} />;
  return (
    <>
      <Pressable onPress={() => setOpen(true)} accessibilityRole="button" accessibilityLabel={`${label}, ${value.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: space(3), borderRadius: radius.input, backgroundColor: color.raised }}>
        <Text style={[type.body, type.number, { fontWeight: '700' }]}>{value.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</Text>
      </Pressable>
      {open && (
        <DateTimePicker
          value={value}
          mode="time"
          onChange={(e, d) => {
            setOpen(false);
            if (e.type === 'set' && d) onChange(d);
          }}
        />
      )}
    </>
  );
}
