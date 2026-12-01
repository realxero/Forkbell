import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startingWeight } from './index.ts';

test('a first weight comes from a related lift before bodyweight, and is cautious', () => {
  // Bench e1rm 100 kg → dumbbell press 37 kg per hand max; 8–12 reps at 3 in reserve ≈ 37/(1+15/30) ≈ 24.7 → 22.5 in 2.5 steps.
  const fromBench = startingWeight({ name: 'Dumbbell bench press', repMax: 12, stepKg: 2.5, known: { 'Bench press': 100 }, bodyweightKg: 80, sex: 'male' });
  assert.equal(fromBench?.weightKg, 22.5);
  assert.match(fromBench!.note, /bench press, per dumbbell/);
  // No related lift: 80 kg man, beginner bench 0.5×BW = 40 kg; 3×5–8 at 11 reps ≈ 27.9 × 0.9 ≈ 25.1 → 25.
  const fromBody = startingWeight({ name: 'Bench press', repMax: 8, stepKg: 2.5, known: {}, bodyweightKg: 80, sex: 'male' });
  assert.equal(fromBody?.weightKg, 25);
  assert.equal(fromBody?.basis, 'your bodyweight');
  // Nothing to go on, or a lift it doesn't know.
  assert.equal(startingWeight({ name: 'Bench press', repMax: 8, stepKg: 2.5, known: {}, bodyweightKg: null, sex: null }), null);
  assert.equal(startingWeight({ name: 'Zercher carry', repMax: 8, stepKg: 2.5, known: {}, bodyweightKg: 80, sex: null }), null);
  // Never below one step.
  assert.equal(startingWeight({ name: 'Cable lateral raise', repMax: 15, stepKg: 2.5, known: {}, bodyweightKg: 50, sex: 'female' })?.weightKg, 2.5);
});
