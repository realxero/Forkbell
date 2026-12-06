// A workout Bell built: the exercises, then Start. Nothing begins until the
// person taps it, and the app fills in weights from their history.
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { todayLocal, type WorkoutProposal } from '@forkbell/shared';
import { Pressable } from './Tap';
import { startWorkout } from '../lib/actions';
import { ApiError } from '../lib/api';
import { buttons } from '../lib/buttons';
import { haptic } from '../lib/haptics';
import { color, space, type } from '../lib/theme';

export function WorkoutProposalCard({ plan, onStarted }: { plan: WorkoutProposal; onStarted?: () => void }) {
  const [state, setState] = useState<'ready' | 'starting' | string>('ready');
  const start = async () => {
    haptic.tap();
    setState('starting');
    try {
      const w = await startWorkout(todayLocal(), undefined, false, plan);
      setState('ready');
      onStarted?.();
      router.push({ pathname: '/workout', params: { id: w.id } });
    } catch (e) {
      setState(e instanceof ApiError && e.status === 409 ? 'You already have a workout going. Finish or discard it first (Train tab).' : e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <View style={s.card}>
      <Text style={type.title}>{plan.name}</Text>
      {plan.note && <Text style={type.small}>{plan.note}</Text>}
      <View>
        {plan.items.map((x, i) => (
          <View key={x.exercise.id} style={[s.row, i > 0 && s.line]}>
            <Text style={[type.body, { flex: 1 }]}>{x.exercise.name}</Text>
            <Text style={[type.small, type.number]}>
              {x.sets} × {x.repMin === x.repMax ? x.repMin : `${x.repMin}–${x.repMax}`}
            </Text>
          </View>
        ))}
      </View>
      <Pressable onPress={() => void start()} disabled={state === 'starting'} style={[buttons.filled, state === 'starting' && { opacity: 0.6 }]} accessibilityRole="button" accessibilityLabel={`Start ${plan.name}`}>
        <Text style={buttons.filledText}>{state === 'starting' ? 'Starting…' : 'Start this workout'}</Text>
      </Pressable>
      {state !== 'ready' && state !== 'starting' && <Text style={[type.small, { color: color.over }]}>{state}</Text>}
    </View>
  );
}

const s = StyleSheet.create({
  card: { gap: space(3), marginTop: space(1) },
  row: { flexDirection: 'row', alignItems: 'center', gap: space(3), paddingVertical: space(2) },
  line: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.line },
});
