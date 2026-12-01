// What a workout holds before you start it: each movement's picture, name and
// sets × reps (like Ladder's preview). Used on Train and when planning a day.
// Tap a movement to learn about it; with onChanged, the swap button replaces it
// in this day of the program.
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { Exercise, Routine } from '@forkbell/shared';
import { ExercisePicker, Thumb } from './ExercisePicker';
import { SwapSheet } from './SwapSheet';
import { Pressable } from './Tap';
import { api } from '../lib/api';
import { showToast } from '../lib/toast';
import { color, space, type } from '../lib/theme';

export function RoutinePreview({ routine, max = 8, onChanged, onLeave }: { routine: Routine; max?: number; onChanged?: () => void; /** close a sheet this sits in before opening a page */ onLeave?: () => void }) {
  const [swapping, setSwapping] = useState<number | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  if (!routine.exercises.length) return <Text style={type.small}>No exercises yet. Edit this day to add some.</Text>;
  const more = routine.exercises.length - max;

  const replace = async (i: number, e: Exercise) => {
    const old = routine.exercises[i]!.exercise.name;
    try {
      await api(`/api/routines/${routine.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: routine.name,
          exercises: routine.exercises.map((x, j) => ({ exerciseId: j === i ? e.id : x.exercise.id, sets: x.sets, repMin: x.repMin, repMax: Math.max(x.repMin, x.repMax), restSeconds: x.restSeconds, superset: x.superset ?? null })),
        }),
      });
      showToast(`${e.name} replaces ${old} on ${routine.name}`);
      onChanged?.();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <View style={{ gap: space(1) }}>
      {routine.exercises.slice(0, max).map((x, i) => (
        <View key={`${x.exercise.id}-${i}`} style={s.row}>
          <Pressable
            onPress={() => {
              onLeave?.();
              router.push({ pathname: '/exercise', params: { id: x.exercise.id } });
            }}
            style={({ pressed }) => [s.main, pressed && { opacity: 0.7 }]}
            accessibilityRole="link"
            accessibilityLabel={`${x.exercise.name}, ${x.sets} sets of ${x.repMin} to ${x.repMax}`}
            accessibilityHint="Shows how to do it and your history"
          >
            <Thumb e={x.exercise} size={40} />
            <Text style={[type.body, { flex: 1 }]} numberOfLines={1}>{x.exercise.name}</Text>
            <Text style={[type.small, type.number]}>
              {x.sets} × {x.repMin === x.repMax ? x.repMin : `${x.repMin}–${x.repMax}`}
            </Text>
          </Pressable>
          {onChanged && (
            <Pressable onPress={() => setSwapping(i)} style={s.swap} accessibilityLabel={`Swap ${x.exercise.name}`}>
              <Ionicons name="swap-horizontal" size={20} color={color.ironSoft} />
            </Pressable>
          )}
        </View>
      ))}
      {more > 0 && <Text style={[type.small, { color: color.ironSoft }]}>and {more} more</Text>}
      {onChanged && (
        <>
          <SwapSheet
            target={swapping !== null ? (routine.exercises[swapping]?.exercise ?? null) : null}
            onPick={(e) => {
              const i = swapping!;
              setSwapping(null);
              void replace(i, e);
            }}
            onPickAny={() => {
              setPicking(swapping);
              setSwapping(null);
            }}
            onClose={() => setSwapping(null)}
          />
          <ExercisePicker
            visible={picking !== null}
            title="Swap for…"
            initialMuscle={picking !== null ? (routine.exercises[picking]?.exercise.muscle ?? null) : null}
            onPick={(e) => {
              const i = picking!;
              setPicking(null);
              void replace(i, e);
            }}
            onClose={() => setPicking(null)}
          />
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center' },
  main: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: space(3), minHeight: 44 },
  swap: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
});
