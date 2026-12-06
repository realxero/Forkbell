// Regression tests for the API, against a real server and database. They pin
// down behaviour that broke (or nearly did) before, so it can't quietly come back.
//   DATABASE_ADMIN_URL=... DATABASE_URL=... pnpm --filter @forkbell/server test:api
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BASE, caller, newUser, serverLog, startServer, stopServer } from './harness.ts';
import { addDays, todayIn } from '@forkbell/shared';

const NOT_HERE = 'Your Forkbell server doesn’t have this yet. Update the server to the same version as the app.';
const anon = caller(null);

before(startServer);
after(stopServer);
const explain = (what: string) => `${what}\n--- server log ---\n${serverLog().slice(-3000)}`;

test('health, and signed-out requests get a JSON 401', async () => {
  assert.equal((await anon('GET', '/healthz')).status, 200);
  const r = await anon('GET', '/api/me');
  assert.equal(r.status, 401);
  assert.match(r.type, /json/);
});

test('an /api path the server lacks is a JSON 404, never the web page', async () => {
  const u = await newUser();
  const r = await u.call('GET', '/api/not-a-real-thing');
  assert.equal(r.status, 404);
  assert.match(r.type, /json/, 'answered with a page: the app would blame the reverse proxy');
  assert.equal(r.body.error, NOT_HERE);
});

/** Every /api path the app's source asks for, with placeholders filled in. */
async function appPaths() {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../app');
  const files: string[] = [];
  for (const dir of ['app', 'lib', 'components', 'modules']) {
    const entries = await readdir(path.join(root, dir), { recursive: true, withFileTypes: true }).catch(() => []);
    // lib/profile.ts only lists path prefixes that can be shared; it doesn't call them.
    for (const e of entries) if (e.isFile() && /\.tsx?$/.test(e.name) && !(dir === 'lib' && e.name === 'profile.ts')) files.push(path.join(e.parentPath, e.name));
  }
  const found = new Set<string>();
  for (const f of files) {
    const src = await readFile(f, 'utf8');
    for (const m of src.matchAll(/['"`](\/api\/[^'"`\s]*)/g)) {
      let p = m[1]!;
      if (p.startsWith('/api/media/')) continue; // public pictures, checked below
      const [pathPart, query] = p.split('?') as [string, string | undefined];
      let fixed = pathPart.replace(/\$\{[^}]*\}/g, '00000000-0000-4000-8000-000000000000');
      if (fixed.endsWith('/')) fixed += '00000000-0000-4000-8000-000000000000';
      p = fixed + (query ? `?${query.replace(/\$\{[^}]*\}/g, '2026-10-24')}` : '');
      found.add(p);
    }
  }
  return [...found].sort();
}

test('every API path the app calls exists on the server', async () => {
  const u = await newUser();
  const paths = await appPaths();
  assert.ok(paths.length > 40, `found ${paths.length} paths`);
  const missing: string[] = [];
  for (const p of paths) {
    let exists = false;
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      const r = await u.call(method, p, method === 'GET' || method === 'DELETE' ? undefined : {});
      assert.ok(r.status < 500 || [502, 503].includes(r.status), explain(`${method} ${p} crashed with ${r.status}: ${r.text.slice(0, 200)}`));
      if (!(r.status === 404 && r.body?.error === NOT_HERE)) {
        exists = true;
        break;
      }
    }
    if (!exists) missing.push(p);
  }
  assert.deepEqual(missing, [], 'the app calls these, but the server has no such route');
});

test('stretches: warm-ups, stretches and foam rolling, with pictures the server will fetch', async () => {
  const u = await newUser();
  const r = await u.call('GET', '/api/stretches');
  assert.equal(r.status, 200);
  const list = r.body.stretches as { kind: string; howToRef: string; pictures: number }[];
  assert.ok(list.length >= 100);
  for (const kind of ['dynamic', 'static', 'roll']) assert.ok(list.some((s) => s.kind === kind), kind);
  const pic = await anon('GET', `/api/media/exercise/${encodeURIComponent(list[0]!.howToRef)}/0.jpg`);
  assert.notEqual(pic.status, 404, 'a stretch picture must be one the server allows');
});

test('medication reminder times: saved per dose, kept when not sent, checked when sent', async () => {
  const u = await newUser();
  const made = await u.call('POST', '/api/wellbeing/medications', { name: 'Vitamin D', dose: '1000 IU', timesPerDay: 2, notes: null, reminderTimes: ['08:00', ''] });
  assert.equal(made.status, 201, made.text);
  const get = async () => (await u.call('GET', '/api/wellbeing?today=2026-10-24')).body.medications[0];
  assert.deepEqual((await get()).reminderTimes, ['08:00', null]);
  // Pausing it from an older app (no reminderTimes) must not wipe the times.
  assert.equal((await u.call('PUT', `/api/wellbeing/medications/${made.body.id}`, { name: 'Vitamin D', dose: '1000 IU', timesPerDay: 2, notes: null, active: false })).status, 200);
  assert.deepEqual((await get()).reminderTimes, ['08:00', null]);
  assert.equal((await u.call('PUT', `/api/wellbeing/medications/${made.body.id}`, { name: 'Vitamin D', dose: null, timesPerDay: 1, notes: null, reminderTimes: ['25:00'] })).status, 400);
});

test('saved plates and bowls survive a round trip through preferences', async () => {
  const u = await newUser();
  const me = (await u.call('GET', '/api/me')).body;
  const containers = [{ id: 'p1', name: 'Big plate', grams: 410 }];
  assert.equal((await u.call('PUT', '/api/me/preferences', { ...me.preferences, containers })).status, 200);
  assert.deepEqual((await u.call('GET', '/api/me')).body.preferences.containers, containers);
});

test('Pick for me starts a workout of built-in exercises for the most rested muscles', async () => {
  const u = await newUser();
  const r = await u.call('POST', '/api/workouts', { date: '2026-10-25', generate: true });
  assert.equal(r.status, 201, explain(JSON.stringify(r.body)));
  const w = r.body.workout;
  assert.ok(w.exercises.length >= 3, `${w.exercises.length} exercises`);
  assert.ok(w.exercises.every((e: { sets: unknown[] }) => e.sets.length === 3));
  assert.notEqual(w.name, 'Workout');
});

test("a workout Bell suggested starts with its exercises, in order, and skips anyone else's", async () => {
  const u = await newUser();
  const other = await newUser();
  const lib = (await u.call('GET', '/api/exercises')).body.exercises as { id: string; name: string }[];
  const [a, b] = [lib.find((x) => x.name === 'Back squat') ?? lib[0]!, lib.find((x) => x.name === 'Bench press') ?? lib[1]!];
  const theirs = (await other.call('POST', '/api/exercises', { name: 'Secret lift', muscle: 'chest', equipment: 'barbell', kind: 'weight' })).body;
  const plan = { name: 'Legs and chest', items: [{ exerciseId: a.id, sets: 4, repMin: 5, repMax: 8 }, { exerciseId: theirs.exercise.id, sets: 3, repMin: 8, repMax: 12 }, { exerciseId: b.id, sets: 3, repMin: 12, repMax: 8 }] };
  const r = await u.call('POST', '/api/workouts', { date: '2026-10-25', plan });
  assert.equal(r.status, 201, explain(JSON.stringify(r.body)));
  const w = r.body.workout;
  assert.equal(w.name, 'Legs and chest');
  assert.deepEqual(w.exercises.map((e: { exercise: { id: string } }) => e.exercise.id), [a.id, b.id]);
  assert.deepEqual([w.exercises[0].sets.length, w.exercises[0].repMin, w.exercises[0].repMax], [4, 5, 8]);
  assert.deepEqual([w.exercises[1].repMin, w.exercises[1].repMax], [8, 12], 'a backwards range is put right');
});

test('a diet break that has ended gives the old goals back', async () => {
  const u = await newUser();
  const me = (await u.call('GET', '/api/me')).body;
  const old = { kcal: 1900, protein: 160, carbs: 180, fat: 60 };
  await u.call('PUT', '/api/me/goals', { kcal: 2500, protein: 160, carbs: 290, fat: 78 });
  // Still on the break today: maintenance stays.
  await u.call('PUT', '/api/me/preferences', { ...me.preferences, dietBreak: { until: todayIn(me.timeZone), goals: old } });
  assert.equal((await u.call('GET', '/api/me')).body.goals.kcal, 2500);
  // Ended yesterday: the goals come back and the break is cleared.
  await u.call('PUT', '/api/me/preferences', { ...me.preferences, dietBreak: { until: '2020-01-01', goals: old } });
  const after = (await u.call('GET', '/api/me')).body;
  assert.deepEqual(after.goals, old);
  assert.equal(after.preferences.dietBreak, null);
});

test('calorie goal paths don’t fight: weekday goals follow a plan, saving goals ends a break, bookkeeping survives a stale save', async () => {
  const u = await newUser();
  const me = (await u.call('GET', '/api/me')).body;
  const today = todayIn(me.timeZone);
  const cut = { kcal: 1900, protein: 160, carbs: 180, fat: 60 };
  // A break that ended: the everyday goal drops 600 back to the cut, and Saturday's higher goal drops with it.
  await u.call('PUT', '/api/me/goals', { kcal: 2500, protein: 160, carbs: 290, fat: 78 });
  await u.call('PUT', '/api/me/weekday-goals', { '6': { kcal: 2800, protein: 160, carbs: null, fat: null } });
  await u.call('PUT', '/api/me/preferences', { ...me.preferences, dietBreak: { until: '2020-01-01', goals: cut } });
  const back = (await u.call('GET', '/api/me')).body;
  assert.equal(back.goals.kcal, 1900);
  assert.equal(back.weekdayGoals['6'].kcal, 2200);

  // Saving goals yourself during a break ends it, so the old goals don't come back over the new ones.
  await u.call('PUT', '/api/me/preferences', { ...back.preferences, dietBreak: { until: today, goals: cut } });
  const saved = await u.call('PUT', '/api/me/goals', { kcal: 2300, protein: 160, carbs: 250, fat: 70 });
  assert.equal(saved.body.endedBreak, true);
  const kept = (await u.call('GET', '/api/me')).body;
  assert.equal(kept.preferences.dietBreak, null);
  assert.equal(kept.goals.kcal, 2300);
  assert.equal(kept.weekdayGoals['6'].kcal, 2200, 'a goal set by hand leaves weekday goals alone');

  // A plan change (shiftWeekdays) moves weekday goals by the same amount.
  await u.call('PUT', '/api/me/goals', { kcal: 2100, protein: 160, carbs: 220, fat: 64, shiftWeekdays: true });
  assert.equal((await u.call('GET', '/api/me')).body.weekdayGoals['6'].kcal, 2000);

  // A reverse diet keeps a goal changed by hand until its next weekly step.
  await u.call('PUT', '/api/me/preferences', { ...kept.preferences, reverseDiet: { from: addDays(today, -8), startKcal: 2100, targetKcal: 2600, step: 100 } });
  assert.equal((await u.call('GET', '/api/me')).body.goals.kcal, 2200, 'one week in: one step');
  await u.call('PUT', '/api/me/goals', { kcal: 2150, protein: 160, carbs: 230, fat: 66 });
  const mid = (await u.call('GET', '/api/me')).body;
  assert.equal(mid.goals.kcal, 2150, 'not put back to 2200 on the next load');
  assert.equal(mid.preferences.reverseDiet.week, 1);

  // The check-in week the server has handled can't be reset by the app saving an older copy of preferences.
  await u.call('PUT', '/api/me/preferences', { ...mid.preferences, reverseDiet: null, autoCheckIn: true });
  await u.call('GET', `/api/progress?today=${today}`);
  const handled = (await u.call('GET', '/api/me')).body.preferences;
  assert.ok(handled.checkInWeek, 'the week is marked handled');
  await u.call('PUT', '/api/me/preferences', { ...handled, checkInWeek: null, patterns: !handled.patterns });
  assert.equal((await u.call('GET', '/api/me')).body.preferences.checkInWeek, handled.checkInWeek);
});

test('a reverse diet steps calories up each week and ends at its target', async () => {
  const u = await newUser();
  const me = (await u.call('GET', '/api/me')).body;
  await u.call('PUT', '/api/me/goals', { kcal: 1800, protein: 160, carbs: 180, fat: 60 });
  const today = todayIn(me.timeZone);
  await u.call('PUT', '/api/me/preferences', { ...me.preferences, reverseDiet: { from: addDays(today, -14), startKcal: 1800, targetKcal: 2150, step: 100 } });
  const mid = (await u.call('GET', '/api/me')).body;
  assert.equal(mid.goals.kcal, 2000);
  assert.equal(mid.goals.protein, 160, 'protein stays');
  assert.ok(mid.goals.carbs > 180 && mid.goals.fat > 60);
  await u.call('PUT', '/api/me/preferences', { ...mid.preferences, reverseDiet: { from: addDays(today, -70), startKcal: 1800, targetKcal: 2150, step: 100 } });
  const done = (await u.call('GET', '/api/me')).body;
  assert.equal(done.goals.kcal, 2150);
  assert.equal(done.preferences.reverseDiet, null);
});

test('export: your diary as JSON and CSV, nothing secret, nothing of anyone else', async () => {
  const a = await newUser('Alice');
  const b = await newUser('Bob');
  const food = { name: 'Regression oats', brand: null, source: 'custom', sourceId: null, per100: { kcal: 380, protein: 13, carbs: 67, fat: 7 }, servingGrams: null, servingLabel: null, barcode: null, portions: [] };
  const add = await a.call('POST', '/api/diary', { date: '2026-10-24', meal: 'breakfast', grams: 50, food });
  assert.ok(add.status < 300, add.text);
  const json = await a.call('GET', '/api/export');
  assert.equal(json.status, 200);
  assert.equal(json.body.data.diaryEntries.length, 1);
  assert.ok(!/token_hash|tokenHash|keyCiphertext|key_ciphertext/.test(json.text), 'no secrets in the export');
  const csv = await a.call('GET', '/api/export/diary.csv');
  assert.match(csv.type, /text\/csv/);
  assert.match(csv.text, /2026-10-24,breakfast,Regression oats,,50 g,50,190/);
  assert.equal((await b.call('GET', '/api/export')).body.data.diaryEntries.length, 0, "Bob's export has none of Alice's diary");
});

test('CSV export: a food name that looks like a formula is shown, never run', async () => {
  const a = await newUser();
  const food = { name: '=HYPERLINK("http://example.com","x")', brand: '+brand', source: 'custom', sourceId: null, per100: { kcal: 100, protein: 5, carbs: 10, fat: 4.4 }, servingGrams: null, servingLabel: null, barcode: null, portions: [] };
  assert.ok((await a.call('POST', '/api/diary', { date: '2026-10-24', meal: 'lunch', grams: 10, food })).status < 300);
  const csv = (await a.call('GET', '/api/export/diary.csv')).text;
  assert.ok(csv.includes(`"'=HYPERLINK(""http://example.com"",""x"")"`), csv);
  assert.ok(csv.includes(",'+brand,"), csv);
});

test('a Shortcut key only works for Shortcuts, and stops working when removed', async () => {
  const u = await newUser();
  const made = await u.call('POST', '/api/shortcuts/keys', { label: 'Test' });
  assert.equal(made.status, 201);
  const key = caller(made.body.token);
  assert.equal((await key('GET', '/api/me')).status, 403, 'a key cannot read the account');
  assert.equal((await key('GET', '/api/export')).status, 403, 'or export it');
  assert.equal((await key('POST', '/api/shortcuts/keys', { label: 'Another' })).status, 403, 'or make more keys');
  const today = await key('GET', '/api/shortcuts/today?today=2026-10-24');
  assert.equal(today.status, 200, today.text);
  assert.equal(typeof today.body.speak, 'string');
  const list = (await u.call('GET', '/api/shortcuts/keys')).body.keys;
  assert.equal(list.length, 1);
  assert.equal((await u.call('DELETE', `/api/shortcuts/keys/${list[0].id}`)).status, 200);
  assert.equal((await key('GET', '/api/shortcuts/today')).status, 401, 'removed means removed');
});

test('the web page is never cached, so a new version shows on the next load', async () => {
  // Only when the server serves the web app (WEB_DIR set, as in the Docker image and the monkey test).
  if (!process.env.WEB_DIR) return;
  const r = await fetch('http://localhost:' + (process.env.TEST_PORT ?? 3999) + '/stretches');
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  const form = await fetch('http://localhost:' + (process.env.TEST_PORT ?? 3999) + '/form/index.html?ex=Squat&theme=dark');
  assert.equal(form.headers.get('cache-control'), 'no-cache', 'nor is the Form check page');
});

test('streaks for Bell’s celebrations: a light route with start dates', async () => {
  const u = await newUser();
  const r = await u.call('GET', '/api/progress/streaks?today=2026-10-25');
  assert.equal(r.status, 200);
  assert.equal(r.body.foodDays, 0);
  assert.equal(r.body.foodSince, null);
  assert.equal(r.body.workoutWeeks, 0);
});

test('an exercise page lists variations and ways to progress besides weight', async () => {
  const u = await newUser();
  const list = await u.call('GET', '/api/exercises?q=bench press');
  const bench = list.body.exercises.find((e: { name: string }) => e.name === 'Bench press');
  assert.ok(bench, 'the built-in bench press');
  const r = await u.call('GET', `/api/exercises/${bench.id}`);
  assert.equal(r.status, 200);
  const names = r.body.variations.map((v: { exercise: { name: string } }) => v.exercise.name);
  assert.ok(names.includes('Incline bench press'), names.join(', '));
  assert.ok(r.body.variations.every((v: { level: string }) => ['harder', 'angle', 'easier'].includes(v.level)));
  assert.ok(r.body.progressIdeas.some((i: { key: string }) => i.key === 'slow'));
});

test('without a speech server, Bell says so and the app uses the phone’s voice', async () => {
  const u = await newUser();
  assert.equal((await u.call('GET', '/api/bell/status')).body.tts, false);
  assert.equal((await u.call('GET', '/api/bell/voices')).body.server, false);
  const r = await u.call('GET', '/api/bell/speak?text=hello');
  assert.equal(r.status, 404);
  assert.match(r.type, /json/);
});

test('water: add (once, even if sent twice), total by day, undo, and nobody else sees it', async () => {
  const a = await newUser('Alice');
  const b = await newUser('Bob');
  const id = crypto.randomUUID();
  assert.equal((await a.call('POST', '/api/wellbeing/water', { id, date: '2026-10-25', ml: 500 })).status, 201);
  assert.equal((await a.call('POST', '/api/wellbeing/water', { id, date: '2026-10-25', ml: 500 })).status, 201, 'a resend is fine');
  assert.equal((await a.call('POST', '/api/wellbeing/water', { date: '2026-10-25', ml: 237 })).status, 201);
  assert.equal((await a.call('POST', '/api/wellbeing/water', { date: '2026-10-24', ml: 1000 })).status, 201);
  assert.equal((await a.call('POST', '/api/wellbeing/water', { date: '2026-10-25', ml: 0 })).status, 400);
  assert.equal((await a.call('POST', '/api/wellbeing/water', { date: '2026-10-25', ml: 9000 })).status, 400);
  const day = (await a.call('GET', '/api/wellbeing/water/2026-10-25')).body;
  assert.equal(day.totalMl, 737, 'the resend was counted once, other days are apart');
  assert.deepEqual(day.entries.map((e: { ml: number }) => e.ml), [500, 237], 'in the order they were logged');
  assert.equal((await b.call('GET', '/api/wellbeing/water/2026-10-25')).body.totalMl, 0, "Bob can't see Alice's water");
  assert.equal((await b.call('DELETE', `/api/wellbeing/water/${id}`)).status, 404, "or take it back");
  assert.equal((await a.call('DELETE', `/api/wellbeing/water/${day.entries[1].id}`)).status, 200);
  assert.equal((await a.call('GET', '/api/wellbeing/water/2026-10-25')).body.totalMl, 500);
  const exported = (await a.call('GET', '/api/export')).body.data.waterEntries;
  assert.equal(exported.length, 2, 'water is in the export');
  assert.equal((await b.call('GET', '/api/export')).body.data.waterEntries.length, 0);
  const me = (await a.call('GET', '/api/me')).body;
  assert.deepEqual(me.preferences.water, { show: true, goalMl: 2000 }, 'the goal starts at 2 L, card shown');
  assert.equal((await a.call('PUT', '/api/me/preferences', { ...me.preferences, water: { show: false, goalMl: 3000 } })).status, 200);
  assert.deepEqual((await a.call('GET', '/api/me')).body.preferences.water, { show: false, goalMl: 3000 });
});

test('workouts keep supersets and drop sets; drop sets never set records', async () => {
  const u = await newUser();
  const list = (await u.call('GET', '/api/exercises')).body.exercises as { id: string; name: string; kind: string }[];
  const [a, b, c] = list.filter((x) => x.kind === 'weight');
  const started = await u.call('POST', '/api/workouts', { date: '2026-10-25' });
  assert.ok(started.status < 300, started.text);
  const id = started.body.workout.id;
  const set = (kg: number, extra: Record<string, unknown> = {}) => ({ weightKg: kg, reps: 8, seconds: null, rpe: null, warmup: false, done: true, ...extra });
  const ex = (exerciseId: string, sets: unknown[], superset: number | null) => ({ exerciseId, restSeconds: 90, targetSets: null, repMin: null, repMax: null, sets, superset });
  const saved = await u.call('PUT', `/api/workouts/${id}`, {
    name: 'Supersets',
    date: '2026-10-25',
    notes: null,
    exercises: [ex(a!.id, [set(100), set(80, { drop: true }), set(60, { drop: true, warmup: true })], 7), ex(b!.id, [set(40)], 7), ex(c!.id, [set(20)], 9)],
  });
  assert.equal(saved.status, 200, saved.text);
  const w = (await u.call('GET', `/api/workouts/${id}`)).body.workout;
  assert.deepEqual(w.exercises.map((e: { superset: number | null }) => e.superset), [1, 1, null], 'renumbered, and a superset of one is none');
  assert.deepEqual(w.exercises[0].sets.map((s: { drop: boolean }) => s.drop), [false, true, false], 'a warm-up is never also a drop set');
  // An older app that doesn't send these still saves.
  const old = await u.call('PUT', `/api/workouts/${id}`, { name: 'Old app', date: '2026-10-25', notes: null, exercises: [{ exerciseId: a!.id, restSeconds: 90, targetSets: null, repMin: null, repMax: null, sets: [{ weightKg: 100, reps: 8, seconds: null, rpe: null, warmup: false, done: true }] }] });
  assert.equal(old.status, 200, old.text);
  await u.call('PUT', `/api/workouts/${id}`, { name: 'Drops', date: '2026-10-25', notes: null, exercises: [ex(a!.id, [set(100, { reps: 3 }), set(90, { drop: true, reps: 12 })], null)] });
  assert.ok((await u.call('POST', `/api/workouts/${id}/finish`, {})).status < 300);
  const records = (await u.call('GET', `/api/exercises/${a!.id}`)).body.records as { kind: string; weightKg: number; reps: number }[];
  const e1rm = records.find((r) => r.kind === 'e1rm');
  assert.equal(e1rm?.weightKg, 100, 'the drop set (90 × 12) is not the best estimated max');
  const csv = await u.call('GET', '/api/export/workouts.csv');
  assert.match(csv.text, /,drop_set,/);
  assert.match(csv.text, /,yes,\r\n/, 'the drop set is marked in the CSV');
});

test('body scans: one per day, a rescan replaces it, and only ever yours', async () => {
  const a = await newUser('Alice');
  const b = await newUser('Bob');
  const front = Array.from({ length: 160 }, (_, h) => [h, -15, 15]);
  const scan = { date: '2026-10-25', sites: { waist: 82.4, hips: 98 }, front, side: null };
  assert.equal((await a.call('PUT', '/api/body-scans', scan)).status, 200);
  assert.equal((await a.call('PUT', '/api/body-scans', { ...scan, sites: { waist: 81 } })).status, 200);
  const mine = (await a.call('GET', '/api/body-scans')).body.scans;
  assert.equal(mine.length, 1, 'the rescan replaced it');
  assert.deepEqual(mine[0].sites, { waist: 81 });
  assert.equal((await a.call('PUT', '/api/body-scans', { ...scan, front: [[0, 1.5, 2]] })).status, 400, 'an outline has to look like one');
  assert.equal((await a.call('PUT', '/api/body-scans', { ...scan, sites: { neck: 40 } })).status, 400);

  const invite = await a.call('POST', '/api/shares/invites', { permissions: ['progress_read'] });
  await b.call('POST', '/api/shares/accept', { code: invite.body.code });
  const asBob = await fetch(`${BASE}/api/body-scans`, { headers: { authorization: `Bearer ${b.token}`, 'x-forkbell-profile': a.id } });
  assert.deepEqual((await asBob.json()).scans, [], 'not even with her progress shared');
  assert.equal((await b.call('DELETE', '/api/body-scans/2026-10-25')).status, 404);
  assert.equal((await a.call('DELETE', '/api/body-scans/2026-10-25')).status, 200);
});

test('progress photos: only yours, never anyone else’s, even family you share everything with', async () => {
  const a = await newUser('Alice');
  const b = await newUser('Bob');
  // A tiny real JPEG-ish payload (the server only checks type and size).
  const bytes = Buffer.alloc(2048, 7);
  const image = `data:image/jpeg;base64,${bytes.toString('base64')}`;
  const up = await a.call('POST', '/api/photos', { date: '2026-10-25', pose: 'front', image });
  assert.equal(up.status, 201, up.text);
  const id = up.body.photo.id;
  assert.equal(up.body.photo.pose, 'front');
  assert.equal((await a.call('POST', '/api/photos', { date: '2026-10-25', pose: 'top', image })).status, 400, 'front, side or back');
  assert.equal((await a.call('POST', '/api/photos', { date: '2026-10-25', pose: 'side', image: 'data:image/gif;base64,AAAA' })).status, 400);
  assert.equal((await a.call('GET', '/api/photos')).body.photos.length, 1);
  const own = await fetch(`${BASE}/api/photos/${id}/image`, { headers: { authorization: `Bearer ${a.token}` } });
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('content-type'), 'image/jpeg');
  assert.ok(Buffer.from(await own.arrayBuffer()).equals(bytes), 'the same picture comes back');

  // Alice shares everything with Bob.
  const invite = await a.call('POST', '/api/shares/invites', { permissions: ['food_read', 'food_write', 'training_read', 'progress_read', 'wellbeing_read'] });
  assert.equal(invite.status, 201, invite.text);
  assert.equal((await b.call('POST', '/api/shares/accept', { code: invite.body.code })).status, 200);
  const asBob = (p: string, method = 'GET') => fetch(`${BASE}${p}`, { method, headers: { authorization: `Bearer ${b.token}`, 'x-forkbell-profile': a.id } });
  assert.equal((await asBob('/api/progress?today=2026-10-25')).status, 200, 'Bob can see her progress');
  assert.deepEqual((await (await asBob('/api/photos')).json()).photos, [], 'but not her photos');
  assert.equal((await asBob(`/api/photos/${id}/image`)).status, 404);
  assert.equal((await asBob(`/api/photos/${id}`, 'DELETE')).status, 404);
  assert.equal((await b.call('GET', `/api/photos/${id}/image`)).status, 404);
  assert.equal((await a.call('GET', '/api/export')).body.data.progressPhotos.length, 1, 'listed in the export');
  assert.ok(!(await a.call('GET', '/api/export')).text.includes(bytes.toString('base64').slice(0, 40)), 'the picture itself is left out of the export');
  assert.equal((await a.call('DELETE', `/api/photos/${id}`)).status, 200);
  assert.equal((await a.call('GET', '/api/photos')).body.photos.length, 0);
});

test('fasting: one at a time, sent twice counts once, ends after it starts, counts toward a streak', async () => {
  const a = await newUser('Alice');
  const b = await newUser('Bob');
  const id = crypto.randomUUID();
  const start = new Date(Date.now() - 17 * 3_600_000).toISOString();
  assert.equal((await a.call('POST', '/api/wellbeing/fasts', { id, startedAt: start, targetHours: 16 })).status, 201);
  assert.equal((await a.call('POST', '/api/wellbeing/fasts', { id, startedAt: start, targetHours: 16 })).status, 201, 'a resend is fine');
  assert.equal((await a.call('POST', '/api/wellbeing/fasts', { targetHours: 16 })).status, 409, 'one at a time');
  assert.equal((await a.call('POST', '/api/wellbeing/fasts', { targetHours: 16, startedAt: new Date(Date.now() + 3_600_000).toISOString() })).status, 400, 'not in the future');
  const open = (await a.call('GET', '/api/wellbeing/fasts')).body;
  assert.equal(open.open.id, id);
  assert.equal((await b.call('GET', '/api/wellbeing/fasts')).body.open, null, "Bob can't see Alice's fast");
  assert.equal((await b.call('POST', `/api/wellbeing/fasts/${id}/end`, {})).status, 404, 'or end it');
  assert.equal((await a.call('POST', `/api/wellbeing/fasts/${id}/end`, { endedAt: new Date(Date.parse(start) - 60_000).toISOString() })).status, 404, 'an end before the start');
  assert.equal((await a.call('POST', `/api/wellbeing/fasts/${id}/end`, {})).status, 200);
  assert.equal((await a.call('POST', `/api/wellbeing/fasts/${id}/end`, {})).status, 200, 'ending twice is fine');
  const after = (await a.call('GET', `/api/wellbeing/fasts?today=${new Date().toISOString().slice(0, 10)}&tz=0`)).body;
  assert.equal(after.open, null);
  assert.equal(after.recent.length, 1);
  assert.equal(after.streak, 1, '17 hours of a 16-hour goal counts');
  assert.equal((await a.call('GET', '/api/export')).body.data.fasts.length, 1, 'fasts are in the export');
  const me = (await a.call('GET', '/api/me')).body;
  assert.deepEqual(me.preferences.fasting, { show: false, hours: 16 }, 'off until you turn it on');
});

test('cardio: built in, logged as time and distance, longest time is the record', async () => {
  const u = await newUser();
  const list = (await u.call('GET', '/api/exercises')).body.exercises as { id: string; name: string; kind: string }[];
  const run = list.find((x) => x.kind === 'cardio' && x.name === 'Run');
  assert.ok(run, 'Run is a built-in cardio exercise');
  assert.ok(list.filter((x) => x.kind === 'cardio').length >= 12);
  const id = (await u.call('POST', '/api/workouts', { date: '2026-10-25' })).body.workout.id;
  const bout = (seconds: number, distanceM: number | null) => ({ weightKg: null, reps: null, seconds, rpe: null, warmup: false, done: true, distanceM });
  const saved = await u.call('PUT', `/api/workouts/${id}`, { name: 'Run', date: '2026-10-25', notes: null, exercises: [{ exerciseId: run!.id, restSeconds: 0, targetSets: null, repMin: null, repMax: null, sets: [bout(1800, 5000), bout(600, null)] }] });
  assert.equal(saved.status, 200, saved.text);
  const w = (await u.call('GET', `/api/workouts/${id}`)).body.workout;
  assert.deepEqual(w.exercises[0].sets.map((x: { seconds: number; distanceM: number | null }) => [x.seconds, x.distanceM]), [[1800, 5000], [600, null]]);
  assert.ok((await u.call('POST', `/api/workouts/${id}/finish`, {})).status < 300);
  const records = (await u.call('GET', `/api/exercises/${run!.id}`)).body.records as { kind: string; value: number }[];
  assert.deepEqual(records.map((r) => [r.kind, r.value]), [['time', 1800]]);
  assert.match((await u.call('GET', '/api/export/workouts.csv')).text, /,5\r\n/, 'distance in km in the CSV');
  const made = await u.call('POST', '/api/exercises', { name: 'Battle ropes', muscle: 'full body', equipment: 'cardio', kind: 'cardio', restSeconds: 0 });
  assert.ok(made.status < 300, made.text);
});

test('water: daily totals for a range, for Apple Health', async () => {
  const u = await newUser();
  await u.call('POST', '/api/wellbeing/water', { date: '2026-10-20', ml: 500 });
  await u.call('POST', '/api/wellbeing/water', { date: '2026-10-20', ml: 250 });
  await u.call('POST', '/api/wellbeing/water', { date: '2026-10-22', ml: 1000 });
  await u.call('POST', '/api/wellbeing/water', { date: '2026-10-30', ml: 1000 });
  const r = await u.call('GET', '/api/wellbeing/water?from=2026-10-19&to=2026-10-25');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.days, [{ date: '2026-10-20', ml: 750 }, { date: '2026-10-22', ml: 1000 }]);
  assert.equal((await u.call('GET', '/api/wellbeing/water?from=2026-01-01&to=2026-10-25')).status, 400, 'not a whole year at once');
});

test('a program day keeps its supersets, and a workout started from it has them', async () => {
  const u = await newUser();
  const list = (await u.call('GET', '/api/exercises')).body.exercises as { id: string; kind: string }[];
  const [a, b, c] = list.filter((x) => x.kind === 'weight');
  const program = (await u.call('POST', '/api/programs', { name: 'Arms' })).body.id;
  const day = (await u.call('POST', `/api/programs/${program}/routines`, { name: 'Arm day' })).body.id;
  const item = (exerciseId: string, superset: number | null) => ({ exerciseId, sets: 3, repMin: 8, repMax: 12, restSeconds: 60, superset });
  const saved = await u.call('PUT', `/api/routines/${day}`, { name: 'Arm day', exercises: [item(a!.id, 4), item(b!.id, 4), item(c!.id, 9)] });
  assert.equal(saved.status, 200, saved.text);
  const routine = (await u.call('GET', '/api/programs')).body.programs.find((p: { id: string }) => p.id === program).routines[0];
  assert.deepEqual(routine.exercises.map((x: { superset: number | null }) => x.superset), [1, 1, null], 'renumbered; one alone is no superset');
  const w = (await u.call('POST', '/api/workouts', { date: '2026-10-25', routineId: day })).body.workout;
  assert.deepEqual(w.exercises.map((x: { superset: number | null }) => x.superset), [1, 1, null], 'the workout starts with the superset');
  const old = await u.call('PUT', `/api/routines/${day}`, { name: 'Arm day', exercises: [{ exerciseId: a!.id, sets: 3, repMin: 8, repMax: 12, restSeconds: 60 }] });
  assert.equal(old.status, 200, 'an older app that sends no supersets still saves');
});

test('a past workout: logged finished, beside one going, and its day and times can be fixed', async () => {
  const u = await newUser();
  const going = (await u.call('POST', '/api/workouts', { date: '2026-10-25' })).body.workout;
  const startedAt = '2026-10-20T23:00:00.000Z';
  const finishedAt = '2026-10-21T00:10:00.000Z';
  const r = await u.call('POST', '/api/workouts', { date: '2026-10-20', startedAt, finishedAt });
  assert.equal(r.status, 201, r.text);
  const w = r.body.workout;
  assert.equal(Date.parse(w.finishedAt), Date.parse(finishedAt), 'saved finished, even with another workout going');
  assert.equal((await u.call('POST', '/api/workouts', { date: '2026-10-20', startedAt: finishedAt, finishedAt: startedAt })).status, 400, 'an end before the start');
  const ex = (await u.call('GET', '/api/exercises')).body.exercises.find((x: { kind: string }) => x.kind === 'weight');
  const set = { weightKg: 100, reps: 5, seconds: null, rpe: null, warmup: false, done: true };
  const moved = await u.call('PUT', `/api/workouts/${w.id}`, {
    name: 'Paper log', date: '2026-10-18', notes: null, startedAt: '2026-10-18T17:00:00.000Z', finishedAt: '2026-10-18T18:00:00.000Z',
    exercises: [{ exerciseId: ex.id, restSeconds: 90, targetSets: null, repMin: null, repMax: null, sets: [set] }],
  });
  assert.equal(moved.status, 200, moved.text);
  const after = (await u.call('GET', `/api/workouts/${w.id}`)).body.workout;
  assert.deepEqual([after.date, Date.parse(after.startedAt), Date.parse(after.finishedAt)], ['2026-10-18', Date.parse('2026-10-18T17:00:00Z'), Date.parse('2026-10-18T18:00:00Z')]);
  const sessions = (await u.call('GET', `/api/exercises/${ex.id}`)).body.sessions as { date: string }[];
  assert.ok(sessions.some((x) => x.date === '2026-10-18'), 'the history reads the new day');
  // A workout that's going can't be finished by saving it with a finish time.
  await u.call('PUT', `/api/workouts/${going.id}`, { name: 'Workout', date: '2026-10-25', notes: null, finishedAt: '2026-10-20T00:00:00.000Z', exercises: [] });
  assert.equal((await u.call('GET', `/api/workouts/${going.id}`)).body.workout.finishedAt, null);
});

test('importing workouts from another app: preview, then once only, matching names', async () => {
  const u = await newUser();
  const set = (weightKg: number | null, reps: number | null, extra: Record<string, unknown> = {}) => ({ weightKg, reps, seconds: null, distanceM: null, rpe: null, warmup: false, drop: false, ...extra });
  const workouts = [
    {
      date: '2026-03-15', startedAt: '2026-03-16T01:02:00.000Z', finishedAt: '2026-03-16T02:07:00.000Z', name: 'Push Day', notes: null,
      exercises: [
        { name: 'Bench Press (Barbell)', category: null, superset: null, sets: [set(40, 10, { warmup: true }), set(84, 8), set(60, 12, { drop: true })] },
        { name: 'Zercher Carry Thing', category: null, superset: null, sets: [set(50, 5)] },
      ],
    },
    { date: '2026-03-17', startedAt: '2026-03-17T14:00:00.000Z', finishedAt: '2026-03-17T14:30:00.000Z', name: 'Run', notes: null, exercises: [{ name: 'Morning Jog', category: 'Cardio', superset: null, sets: [set(null, null, { seconds: 1800, distanceM: 5000 })] }] },
  ];
  const preview = await u.call('POST', '/api/import/workouts', { format: 'strong', workouts, dryRun: true });
  assert.equal(preview.status, 200, preview.text);
  assert.equal(preview.body.workouts, 2);
  assert.equal(preview.body.sets, 5);
  assert.ok(preview.body.matched.some((m: { from: string }) => m.from === 'Bench Press (Barbell)'), JSON.stringify(preview.body.matched));
  assert.deepEqual(preview.body.added.sort(), ['Morning Jog', 'Zercher Carry Thing']);
  assert.equal((await u.call('GET', '/api/workouts?limit=10')).body.workouts.length, 0, 'a preview saves nothing');
  const done = await u.call('POST', '/api/import/workouts', { format: 'strong', workouts, dryRun: false });
  assert.equal(done.status, 200, done.text);
  const list = (await u.call('GET', '/api/workouts?limit=10')).body.workouts as { id: string; name: string; finishedAt: string | null }[];
  assert.deepEqual(list.map((w) => w.name).sort(), ['Push Day', 'Run']);
  assert.ok(list.every((w) => w.finishedAt), 'imported finished');
  const push = (await u.call('GET', `/api/workouts/${list.find((w) => w.name === 'Push Day')!.id}`)).body.workout;
  assert.deepEqual(push.exercises[0].sets.map((s: { warmup: boolean; drop: boolean; done: boolean }) => [s.warmup, s.drop, s.done]), [[true, false, true], [false, false, true], [false, true, true]]);
  const mine = (await u.call('GET', '/api/exercises')).body.exercises as { name: string; kind: string }[];
  assert.equal(mine.find((e) => e.name === 'Morning Jog')?.kind, 'cardio', 'a new exercise gets its kind from its sets');
  const again = await u.call('POST', '/api/import/workouts', { format: 'strong', workouts, dryRun: false });
  assert.equal(again.body.workouts, 0);
  assert.equal(again.body.skipped, 2, 'the same file twice adds nothing');
});

test('times come back as ISO 8601, which phones can read', async () => {
  const u = await newUser();
  const w = (await u.call('POST', '/api/workouts', { date: '2026-10-25' })).body.workout;
  assert.match(w.startedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?[+-]\d{2}:\d{2}$/, w.startedAt);
  const fast = await u.call('POST', '/api/wellbeing/fasts', { targetHours: 16 });
  assert.equal(fast.status, 201);
  assert.match((await u.call('GET', '/api/wellbeing/fasts')).body.open.startedAt, /T.*[+-]\d{2}:\d{2}$/);
});

test('entries remember how the amount was said, and can have their own name', async () => {
  const u = await newUser();
  const food = (await u.call('POST', '/api/foods', { name: 'Chewy Granola Bar', brand: 'Kirkland', source: 'custom', per100: { kcal: 417, protein: 4, carbs: 70, fat: 13 }, servingGrams: 24, servingLabel: '1 bar', barcode: null })).body.food;
  assert.equal(food.servingLabel, '1 bar');
  const r = await u.call('POST', '/api/diary', { date: '2026-10-25', meal: 'snacks', grams: 48, foodId: food.id, amount: 2, unit: 'serving' });
  assert.equal(r.status, 201, r.text);
  const id = r.body.entry.id;
  let e = (await u.call('GET', '/api/diary/2026-10-25')).body.entries[0];
  assert.deepEqual([e.amount, e.unit, e.name], [2, 'serving', null]);
  assert.equal((await u.call('PATCH', `/api/diary/${id}`, { name: 'Costco granola bars' })).status, 200);
  e = (await u.call('GET', '/api/diary/2026-10-25')).body.entries[0];
  assert.equal(e.name, 'Costco granola bars', 'renamed just this entry');
  assert.equal(e.food.name, 'Chewy Granola Bar', 'the food keeps its name');
  // New grams without new wording drops the old wording, so it can't say "2 bars" for 30 g.
  await u.call('PATCH', `/api/diary/${id}`, { grams: 30 });
  e = (await u.call('GET', '/api/diary/2026-10-25')).body.entries[0];
  assert.deepEqual([e.grams, e.amount, e.unit], [30, null, null]);
  await u.call('PATCH', `/api/diary/${id}`, { grams: 24, amount: 1, unit: 'serving', name: '' });
  e = (await u.call('GET', '/api/diary/2026-10-25')).body.entries[0];
  assert.deepEqual([e.grams, e.amount, e.unit, e.name], [24, 1, 'serving', null], 'an empty name goes back to the food’s');
  await u.call('POST', '/api/diary/copy', { from: '2026-10-25', to: '2026-10-26' });
  const copy = (await u.call('GET', '/api/diary/2026-10-26')).body.entries[0];
  assert.deepEqual([copy.amount, copy.unit], [1, 'serving'], 'copies keep the wording');
});

test('recent foods remember how last time was said', async () => {
  const u = await newUser();
  const food = (await u.call('POST', '/api/foods', { name: 'Granola bar', brand: null, source: 'custom', per100: { kcal: 417, protein: 4, carbs: 70, fat: 13 }, servingGrams: 24, servingLabel: '1 bar', barcode: null })).body.food;
  await u.call('POST', '/api/diary', { date: '2026-10-25', meal: 'snacks', grams: 24, foodId: food.id, amount: 1, unit: 'serving' });
  const recent = (await u.call('GET', '/api/foods/recent?today=2026-10-25')).body.recent[0];
  assert.deepEqual([recent.lastGrams, recent.lastAmount, recent.lastUnit], [24, 1, 'serving']);
});

test('make an amount one serving of your own food; built-in foods stay as they are', async () => {
  const u = await newUser();
  const mine = (await u.call('POST', '/api/foods', { name: 'Snack Bar', brand: null, source: 'custom', per100: { kcal: 418, protein: 4, carbs: 75, fat: 12 }, servingGrams: null, barcode: null })).body.food;
  const r = await u.call('PATCH', `/api/foods/${mine.id}/serving`, { servingGrams: 48, servingLabel: '1 bar' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.body.food.servingGrams, r.body.food.servingLabel], [48, '1 bar']);
  const builtin = (await u.call('GET', '/api/foods/library')).body.foods.find((f: { source: string }) => f.source === 'builtin');
  if (builtin) assert.equal((await u.call('PATCH', `/api/foods/${builtin.id}/serving`, { servingGrams: 10 })).status, 404);
  const other = await newUser();
  assert.equal((await other.call('PATCH', `/api/foods/${mine.id}/serving`, { servingGrams: 1 })).status, 404, "not someone else's food");
});

test('vitamins and minerals are kept with a food, and only real numbers', async () => {
  const u = await newUser();
  const r = await u.call('POST', '/api/foods', { name: 'Milk', brand: null, source: 'custom', per100: { kcal: 62, protein: 3.3, carbs: 5, fat: 3.3, micros: { calcium: 125, vitaminD: 1.04, iron: null } }, servingGrams: 240, barcode: null });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual(r.body.food.per100.micros, { calcium: 125, vitaminD: 1.04 });
  await u.call('POST', '/api/diary', { date: '2026-10-25', meal: 'breakfast', grams: 240, foodId: r.body.food.id });
  const e = (await u.call('GET', '/api/diary/2026-10-25')).body.entries[0];
  assert.equal(e.food.per100.micros.calcium, 125, 'the diary has them for the day’s totals');
  assert.equal((await u.call('POST', '/api/foods', { name: 'Bad', brand: null, source: 'custom', per100: { kcal: 1, protein: 0, carbs: 0, fat: 0, micros: { calcium: -5 } }, servingGrams: null, barcode: null })).status, 400);
});

test('past days keep the goal they were logged against', async () => {
  const u = await newUser();
  const me = (await u.call('GET', '/api/me')).body;
  await u.call('PUT', '/api/me/goals', { kcal: 2000, protein: 150, carbs: 200, fat: 70 });
  const food = (await u.call('POST', '/api/foods', { name: 'Oats', brand: null, source: 'custom', per100: { kcal: 380, protein: 13, carbs: 67, fat: 7 }, servingGrams: null, barcode: null })).body.food;
  assert.equal((await u.call('POST', '/api/diary', { date: '2026-01-10', meal: 'breakfast', grams: 100, foodId: food.id })).status, 201);
  await u.call('PUT', '/api/me/goals', { kcal: 1500, protein: 150, carbs: 150, fat: 50 });
  assert.equal((await u.call('GET', '/api/diary/2026-01-10')).body.goals.kcal, 2000, 'the old day shows its own goal');
  const totals = (await u.call('GET', '/api/diary/totals?from=2026-01-01&to=2026-01-31')).body.days;
  assert.equal(totals[0].goal, 2000, 'and the month view colours it against that');
  assert.ok(me);
});

test('planned food counts toward nothing until it is marked eaten', async () => {
  const u = await newUser();
  const food = (await u.call('POST', '/api/foods', { name: 'Oats', brand: null, source: 'custom', per100: { kcal: 380, protein: 13, carbs: 67, fat: 7 }, servingGrams: null, barcode: null })).body.food;
  const added = await u.call('POST', '/api/diary', { date: '2026-02-10', meal: 'lunch', grams: 100, foodId: food.id, planned: true });
  assert.equal(added.status, 201);
  let day = (await u.call('GET', '/api/diary/2026-02-10')).body;
  assert.equal(day.entries.length, 0);
  assert.equal(day.planned.length, 1);
  assert.equal(day.totals.kcal, 0, 'planned is not eaten');
  assert.equal((await u.call('GET', '/api/diary/totals?from=2026-02-01&to=2026-02-28')).body.days.length, 0);
  assert.equal((await u.call('PATCH', `/api/diary/${added.body.entry.id}`, { planned: false })).status, 200);
  day = (await u.call('GET', '/api/diary/2026-02-10')).body;
  assert.equal(day.planned.length, 0);
  assert.equal(day.totals.kcal, 380, 'eaten now, so it counts');
  // Eaten at a time you fix by hand.
  const at = '2026-02-10T12:35:00.000Z';
  assert.equal((await u.call('PATCH', `/api/diary/${added.body.entry.id}`, { loggedAt: at })).status, 200);
  day = (await u.call('GET', '/api/diary/2026-02-10')).body;
  assert.equal(day.entries[0].loggedAt, at);
  assert.equal((await u.call('PATCH', `/api/diary/${added.body.entry.id}`, { loggedAt: 'lunchtime' })).status, 400);
});

test('recipes carry vitamins and minerals; the diary export uses entry names and amounts', async () => {
  const u = await newUser();
  const milk = (await u.call('POST', '/api/foods', { name: 'Milk', brand: null, source: 'custom', per100: { kcal: 62, protein: 3.3, carbs: 5, fat: 3.3, micros: { calcium: 125 } }, servingGrams: 240, servingLabel: '1 cup', barcode: null })).body.food;
  const oats = (await u.call('POST', '/api/foods', { name: 'Oats', brand: null, source: 'custom', per100: { kcal: 380, protein: 13, carbs: 67, fat: 7 }, servingGrams: null, barcode: null })).body.food;
  const r = await u.call('POST', '/api/recipes', { name: 'Porridge', servings: 1, items: [{ foodId: milk.id, grams: 200 }, { foodId: oats.id, grams: 50 }] });
  assert.ok(r.status < 300, r.text);
  const porridge = r.body.recipe?.food ?? r.body.food;
  assert.equal(porridge.per100.micros.calcium, 100, '250 mg of calcium in 250 g');
  await u.call('POST', '/api/diary', { date: '2026-10-25', meal: 'breakfast', grams: 240, foodId: milk.id, amount: 1, unit: 'serving', name: 'Glass of milk' });
  const csv = (await u.call('GET', '/api/export/diary.csv')).text;
  assert.match(csv, /^date,meal,food,brand,amount,grams,kcal,.*calcium_mg/);
  assert.match(csv, /Glass of milk,,1 serving \(240 g\),240,148.8,.*,300,/, 'its own name, the amount as logged, and the calcium');
});

test('Siri’s “how am I doing” includes water, and a fast when the timer is on', async () => {
  const u = await newUser();
  const made = await u.call('POST', '/api/shortcuts/keys', { label: 'Siri' });
  const keyToken = made.body.key ?? made.body.token;
  const today = '2026-10-25';
  await u.call('POST', '/api/wellbeing/water', { date: today, ml: 500 });
  const me = (await u.call('GET', '/api/me')).body;
  await u.call('PUT', '/api/me/preferences', { ...me.preferences, fasting: { show: true, hours: 16 } });
  await u.call('POST', '/api/wellbeing/fasts', { targetHours: 16, startedAt: new Date(Date.now() - 5 * 3_600_000).toISOString() });
  const r = await fetch(`${BASE}/api/shortcuts/today?today=${today}`, { headers: { authorization: `Bearer ${keyToken}` } });
  const body = (await r.json()) as { speak: string; waterMl: number; fastingHours: number; widget?: { date: string; kcalEaten: number; waterMl?: number } };
  assert.equal(r.status, 200, JSON.stringify(body));
  assert.equal(body.waterMl, 500);
  // The home screen widget decodes `widget`; without it the widget says it can't reach the server.
  assert.equal(body.widget?.date, today, JSON.stringify(body));
  assert.equal(typeof body.widget?.kcalEaten, 'number');
  assert.equal(body.widget?.waterMl, 500);
  assert.match(body.speak, /17 ounces of water/);
  assert.match(body.speak, /5 hours into your fast/);
});

test('exercise adds to the goal only when turned on, and only above a usual day', async () => {
  const u = await newUser();
  await u.call('PUT', '/api/me/goals', { kcal: 2000, protein: 150, carbs: 200, fat: 70 });
  const days = Array.from({ length: 14 }, (_, i) => ({ date: `2026-10-${String(10 + i).padStart(2, '0')}`, kind: 'active_kcal', value: 400 }));
  days.push({ date: '2026-10-25', kind: 'active_kcal', value: 1000 });
  assert.equal((await u.call('POST', '/api/health/import', { source: 'apple_health', days, weights: [] })).status, 200);
  assert.equal((await u.call('GET', '/api/diary/2026-10-25')).body.bonus, null, 'off to start');
  const me = (await u.call('GET', '/api/me')).body;
  await u.call('PUT', '/api/me/preferences', { ...me.preferences, exerciseAdds: 'half' });
  assert.deepEqual((await u.call('GET', '/api/diary/2026-10-25')).body.bonus, { kcal: 300, activeKcal: 1000, usualKcal: 400 });
});

test('meal slots: renamed and extra ones save, and food can go in them', async () => {
  const u = await newUser();
  const me = (await u.call('GET', '/api/me')).body;
  assert.equal(me.preferences.meals.length, 6);
  assert.deepEqual(me.preferences.meals.filter((m: { show: boolean }) => m.show).map((m: { key: string }) => m.key), ['breakfast', 'lunch', 'dinner', 'snacks']);
  const meals = [{ key: 'breakfast', name: 'Morning', show: true }, { key: 'meal5', name: 'Pre-workout', show: true }, { key: 'lunch', name: 'Lunch', show: true }, { key: 'dinner', name: 'Dinner', show: true }, { key: 'snacks', name: 'Snacks', show: false }, { key: 'meal6', name: 'Meal 6', show: false }];
  assert.equal((await u.call('PUT', '/api/me/preferences', { ...me.preferences, meals })).status, 200);
  assert.deepEqual((await u.call('GET', '/api/me')).body.preferences.meals[1], { key: 'meal5', name: 'Pre-workout', show: true });
  const food = (await u.call('POST', '/api/foods', { name: 'Banana', brand: null, source: 'custom', per100: { kcal: 89, protein: 1, carbs: 23, fat: 0.3 }, servingGrams: 118, barcode: null })).body.food;
  const r = await u.call('POST', '/api/diary', { date: '2026-10-25', meal: 'meal5', grams: 118, foodId: food.id });
  assert.equal(r.status, 201, r.text);
  assert.equal((await u.call('GET', '/api/diary/2026-10-25')).body.entries[0].meal, 'meal5');
  assert.equal((await u.call('POST', '/api/diary', { date: '2026-10-25', meal: 'brunch', grams: 1, foodId: food.id })).status, 400, 'only the six slots');
});

test('readiness this morning comes from your own history', async () => {
  const u = await newUser();
  const days: { date: string; kind: string; value: number }[] = [];
  for (let i = 1; i <= 14; i++) {
    const date = new Date(Date.UTC(2026, 9, 25 - i)).toISOString().slice(0, 10);
    days.push({ date, kind: 'sleep_min', value: 450 }, { date, kind: 'resting_hr', value: 55 + (i % 2) }, { date, kind: 'hrv_ms', value: 60 + (i % 3) });
  }
  days.push({ date: '2026-10-25', kind: 'sleep_min', value: 300 }, { date: '2026-10-25', kind: 'resting_hr', value: 64 }, { date: '2026-10-25', kind: 'hrv_ms', value: 45 });
  assert.equal((await u.call('POST', '/api/health/import', { source: 'apple_health', days, weights: [] })).status, 200);
  const r = (await u.call('GET', '/api/progress?today=2026-10-25')).body.activity.readiness;
  assert.equal(r.label, 'Take it easier', JSON.stringify(r));
  assert.equal(r.sleep.minutes, 300);
  assert.ok(r.reasons.length >= 2);
});

test('AI apps over MCP: a key that reads, a key that logs, and nowhere else', async () => {
  const u = await newUser();
  const rpc = async (token: string, body: unknown) => {
    const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
    return { status: r.status, body: r.status === 202 ? null : ((await r.json()) as { result?: { tools?: { name: string }[]; content?: { text: string }[]; isError?: boolean; protocolVersion?: string }; error?: { message: string } }) };
  };
  const readKey = (await u.call('POST', '/api/shortcuts/keys', { label: 'Claude Desktop', kind: 'mcp' })).body.token as string;
  assert.match(readKey, /^fbm_/);
  const init = await rpc(readKey, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } });
  assert.equal(init.body!.result!.protocolVersion, '2025-06-18');
  assert.equal((await rpc(readKey, { jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202);
  const tools = (await rpc(readKey, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).body!.result!.tools!.map((t) => t.name);
  assert.ok(tools.includes('get_day') && !tools.includes('log_food'), tools.join(','));
  const day = await rpc(readKey, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_day', arguments: { date: '2026-10-25' } } });
  assert.match(day.body!.result!.content![0]!.text, /"date":"2026-10-25"/);
  const refused = await rpc(readKey, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'log_water', arguments: { amount: '500 ml' } } });
  const batch = Array.from({ length: 21 }, (_, i) => ({ jsonrpc: '2.0', id: 100 + i, method: 'tools/list' }));
  assert.equal((await rpc(readKey, batch)).status, 400, 'a batch has 20 calls at most');
  assert.equal((await rpc(readKey, batch.slice(0, 20))).status, 200);
  assert.equal(refused.body!.result!.isError, true, 'a read key can’t log');
  assert.equal((await fetch(`${BASE}/api/me`, { headers: { authorization: `Bearer ${readKey}` } })).status, 403, 'and works nowhere but /mcp');

  const writeKey = (await u.call('POST', '/api/shortcuts/keys', { label: 'Claude logging', kind: 'mcp', canWrite: true })).body.token as string;
  const logged = await rpc(writeKey, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'log_food', arguments: { name: 'Apple', per100: { kcal: 52, protein: 0.3, carbs: 14, fat: 0.2 }, grams: 182, meal: 'snacks', date: '2026-10-25' } } });
  assert.match(logged.body!.result!.content![0]!.text, /Logged Apple, 182 g \(95 kcal\)/);
  assert.equal((await u.call('GET', '/api/diary/2026-10-25')).body.entries.length, 1);
  assert.equal((await rpc('fbm_nope', { jsonrpc: '2.0', id: 6, method: 'ping' })).status, 401);
  const keys = (await u.call('GET', '/api/shortcuts/keys')).body.keys as { kind: string; canWrite: boolean }[];
  assert.deepEqual(keys.map((k) => [k.kind, k.canWrite]).sort(), [['mcp', false], ['mcp', true]]);
});

test('the phone’s time zone: kept per person, and “today” over MCP is their today, not the server’s', async () => {
  const u = await newUser();
  assert.equal((await u.call('GET', '/api/me')).body.timeZone, null);
  assert.equal((await u.call('PUT', '/api/me/time-zone', { timeZone: 'Mars/Olympus_Mons' })).status, 400);
  // Somewhere it isn't UTC's date right now: 14 hours ahead or 11 behind always covers it.
  const utc = new Date().toISOString().slice(0, 10);
  const tz = todayIn('Pacific/Kiritimati') !== utc ? 'Pacific/Kiritimati' : 'Pacific/Pago_Pago';
  const theirs = todayIn(tz);
  assert.notEqual(theirs, utc);
  assert.equal((await u.call('PUT', '/api/me/time-zone', { timeZone: tz })).status, 200);
  assert.equal((await u.call('GET', '/api/me')).body.timeZone, tz);

  const key = (await u.call('POST', '/api/shortcuts/keys', { label: 'Claude logging', kind: 'mcp', canWrite: true })).body.token as string;
  const r = await fetch(`${BASE}/mcp`, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'log_water', arguments: { amount: '250 ml' } } }),
  });
  const said = ((await r.json()) as { result: { content: { text: string }[] } }).result.content[0]!.text;
  assert.match(said, new RegExp(`on ${theirs}`), said);
  assert.equal((await u.call('GET', `/api/wellbeing/water/${theirs}`)).body.totalMl, 250);
});

test('food history from another app: days add up exactly, logged days are left alone, foods stay out of lists', async () => {
  const u = await newUser();
  const line = (date: string, meal: string, name: string, kcal: number, protein: number, carbs: number, fat: number) => ({ date, meal, name, kcal, protein, carbs, fat, fiber: null, sugar: null, sodium: null });
  const lines = [line('2025-03-14', 'breakfast', 'Breakfast (MyFitnessPal)', 420, 25, 55, 12), line('2025-03-14', 'dinner', 'Dinner (MyFitnessPal)', 1350, 80, 120, 60), line('2025-03-15', 'lunch', 'Lunch (MyFitnessPal)', 600, 40, 60, 20)];
  // 2025-03-15 already has food in Forkbell.
  const mine = (await u.call('POST', '/api/foods', { name: 'Toast', brand: null, source: 'custom', per100: { kcal: 265, protein: 9, carbs: 49, fat: 3 }, servingGrams: null, barcode: null })).body.food;
  await u.call('POST', '/api/diary', { date: '2025-03-15', meal: 'breakfast', grams: 50, foodId: mine.id });
  const preview = await u.call('POST', '/api/import/foods', { format: 'myfitnesspal', lines, dryRun: true });
  assert.deepEqual(preview.body, { days: 1, lines: 2, skippedDays: 1, from: '2025-03-14', to: '2025-03-14', dryRun: true });
  const done = await u.call('POST', '/api/import/foods', { format: 'myfitnesspal', lines, dryRun: false });
  assert.equal(done.status, 200, done.text);
  const day = (await u.call('GET', '/api/diary/2025-03-14')).body;
  assert.equal(Math.round(day.totals.kcal), 1770, 'the day adds up exactly, even a 1,350 kcal dinner');
  assert.equal(Math.round(day.totals.protein), 105);
  assert.equal((await u.call('GET', '/api/diary/2025-03-15')).body.entries.length, 1, 'the day already logged is untouched');
  assert.equal((await u.call('GET', '/api/foods/search?q=MyFitnessPal')).body.mine?.length ?? 0, 0, 'imported foods stay out of search');
  const recent = (await u.call('GET', '/api/foods/recent?today=2025-03-16')).body.recent as { food: { name: string } }[];
  assert.ok(!recent.some((r) => /MyFitnessPal/.test(r.food.name)), 'and out of recent foods');
  const again = await u.call('POST', '/api/import/foods', { format: 'myfitnesspal', lines, dryRun: false });
  assert.equal(again.body.lines, 0, 'importing twice adds nothing');
});
