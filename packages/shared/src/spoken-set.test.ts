import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSpokenSet, toKg } from './index.ts';

const lb = (n: number) => Math.round(toKg(n, 'lb') * 1000) / 1000;

test('weight then reps, in the ways people say it', () => {
  for (const said of ['100 for 8', '100 by 8', '100 x 8', '100×8', '100 times 8', 'a hundred for eight', '100 pounds for 8', '100 pounds 8 reps']) {
    assert.deepEqual(parseSpokenSet(said, 'lb', 'weight'), { weightKg: lb(100), reps: 8 }, said);
  }
});

test('reps then weight', () => {
  assert.deepEqual(parseSpokenSet('8 reps at 100', 'lb', 'weight'), { reps: 8, weightKg: lb(100) });
  assert.deepEqual(parseSpokenSet('eight at forty five', 'lb', 'weight'), { reps: 8, weightKg: lb(45) });
});

test('a stated unit wins over the setting', () => {
  assert.deepEqual(parseSpokenSet('60 kilos for 5', 'lb', 'weight'), { weightKg: 60, reps: 5 });
  assert.deepEqual(parseSpokenSet('sixty kg for five', 'kg', 'weight'), { weightKg: 60, reps: 5 });
  assert.deepEqual(parseSpokenSet('62.5 for 5', 'kg', 'weight'), { weightKg: 62.5, reps: 5 });
  assert.deepEqual(parseSpokenSet('sixty two and a half for five', 'kg', 'weight'), { weightKg: 62.5, reps: 5 });
});

test('RPE, reps alone, bodyweight, time, and same again', () => {
  assert.deepEqual(parseSpokenSet('100 for 8 at RPE 8', 'lb', 'weight'), { rpe: 8, weightKg: lb(100), reps: 8 });
  assert.deepEqual(parseSpokenSet('12 reps', 'lb', 'weight'), { reps: 12 });
  assert.deepEqual(parseSpokenSet('twelve', 'lb', 'bodyweight'), { reps: 12 });
  assert.deepEqual(parseSpokenSet('bodyweight for 10', 'lb', 'weight'), { reps: 10 });
  assert.deepEqual(parseSpokenSet('45 seconds', 'lb', 'time'), { seconds: 45 });
  assert.deepEqual(parseSpokenSet('1 minute 30 seconds', 'lb', 'time'), { seconds: 90 });
  assert.deepEqual(parseSpokenSet('Same again', 'lb', 'weight'), { same: true });
});

test('nothing a set can be made of', () => {
  assert.equal(parseSpokenSet('how long should I rest', 'lb', 'weight'), null);
  assert.equal(parseSpokenSet('100', 'lb', 'weight'), null); // weight or reps? ask again
  assert.equal(parseSpokenSet('', 'lb', 'weight'), null);
  assert.equal(parseSpokenSet('100 for 0', 'lb', 'weight'), null);
});
