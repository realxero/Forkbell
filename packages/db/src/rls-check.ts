// Proves row-level security works against a real database:
//   DATABASE_ADMIN_URL=... DATABASE_URL=... pnpm --filter @forkbell/db rls-check
// Creates two throwaway users, gives each a diary entry, then checks — as the
// limited app role — that neither can see, change or delete the other's data,
// even with queries that "forget" to filter by user.
import postgres from 'postgres';
import assert from 'node:assert/strict';

const admin = postgres(process.env.DATABASE_ADMIN_URL!, { max: 1, onnotice: () => {} });
const app = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
const tag = `rls-check-${Date.now()}`;

async function as<T>(userId: string | null, fn: (tx: postgres.TransactionSql) => Promise<T>, profileId?: string) {
  return app.begin(async (tx) => {
    if (userId) await tx`select set_config('app.user_id', ${userId}, true)`;
    if (profileId) await tx`select set_config('app.profile_id', ${profileId}, true)`;
    return fn(tx);
  }) as Promise<T>;
}

try {
  const alice = (await app`select auth_upsert_user(${tag}, 'alice', null, 'Alice') as id`)[0]!.id as string;
  const bob = (await app`select auth_upsert_user(${tag}, 'bob', null, 'Bob') as id`)[0]!.id as string;

  const aliceFood = await as(alice, async (tx) => {
    const [f] = await tx`insert into foods (owner_id, name, source, kcal, protein, carbs, fat) values (${alice}, 'Alice oats', 'custom', 380, 13, 67, 7) returning id`;
    await tx`insert into diary_entries (date, meal, food_id, grams) values ('2026-10-22', 'breakfast', ${f!.id}, 50)`;
    return f!.id as string;
  });
  await as(alice, (tx) => tx`insert into day_status (date) values ('2026-10-22')`);
  assert.equal((await as(bob, (tx) => tx`select * from day_status`)).length, 0, "Bob can't see Alice's finished days");
  await assert.rejects(as(bob, (tx) => tx`insert into day_status (user_id, date) values (${alice}, '2026-10-21')`), "Bob can't finish a day for Alice");

  // No user set: nothing visible, nothing writable.
  assert.equal((await as(null, (tx) => tx`select * from diary_entries`)).length, 0, 'anonymous sees no diary rows');
  await assert.rejects(as(null, (tx) => tx`insert into diary_entries (date, meal, food_id, grams) values ('2026-10-22', 'lunch', ${aliceFood}, 1)`), 'anonymous cannot write');

  // Bob, with deliberately unfiltered queries.
  assert.equal((await as(bob, (tx) => tx`select * from diary_entries`)).length, 0, "Bob can't read Alice's diary");
  assert.equal((await as(bob, (tx) => tx`select * from foods where owner_id is not null`)).length, 0, "Bob can't read Alice's foods");
  assert.equal((await as(bob, (tx) => tx`select * from users`)).length, 1, 'Bob only sees himself');
  assert.equal((await as(bob, (tx) => tx`update diary_entries set grams = 999 returning id`)).length, 0, "Bob can't edit Alice's diary");
  assert.equal((await as(bob, (tx) => tx`delete from diary_entries returning id`)).length, 0, "Bob can't delete Alice's diary");
  await assert.rejects(as(bob, (tx) => tx`insert into diary_entries (user_id, date, meal, food_id, grams) values (${alice}, '2026-10-22', 'lunch', ${aliceFood}, 1)`), "Bob can't write into Alice's diary");
  await assert.rejects(as(bob, (tx) => tx`select * from sessions`), 'the app role cannot read sessions at all');

  // Copying "yesterday" as Bob must not copy Alice's entries into his diary.
  const copied = await as(bob, (tx) => tx`insert into diary_entries (date, meal, food_id, grams) select '2026-10-23', meal, food_id, grams from diary_entries where date = '2026-10-22' returning id`);
  assert.equal(copied.length, 0, "copying a day only copies your own entries");

  // Built-in foods: everyone reads them, nobody using the app can change them.
  const builtins = await as(bob, (tx) => tx`select id from foods where source = 'builtin'`);
  if (builtins.length) {
    assert.equal((await as(bob, (tx) => tx`update foods set kcal = 1 where source = 'builtin' returning id`)).length, 0, "Bob can't edit built-in foods");
    assert.equal((await as(bob, (tx) => tx`delete from foods where source = 'builtin' returning id`)).length, 0, "Bob can't delete built-in foods");
    await assert.rejects(as(bob, (tx) => tx`insert into foods (owner_id, name, source, source_id, kcal, protein, carbs, fat) values (null, 'Fake', 'builtin', ${tag}, 1, 0, 0, 0)`), "Bob can't add built-in foods");
  } else {
    console.warn('No built-in foods found; run the migrator first to check them.');
  }

  // Training: Alice's custom exercise, program, routine and workout.
  const t = await as(alice, async (tx) => {
    const [ex] = await tx`insert into exercises (owner_id, source, name, muscle, equipment, kind) values (${alice}, 'custom', 'Alice press', 'chest', 'machine', 'weight') returning id`;
    const [prog] = await tx`insert into programs (name, active) values ('Alice plan', true) returning id`;
    const [rt] = await tx`insert into routines (program_id, name, position) values (${prog!.id}, 'Day A', 0) returning id`;
    await tx`insert into routine_exercises (routine_id, exercise_id, position, sets, rep_min, rep_max, rest_seconds) values (${rt!.id}, ${ex!.id}, 0, 3, 8, 12, 90)`;
    const [w] = await tx`insert into workouts (date, name, routine_id) values ('2026-10-22', 'Day A', ${rt!.id}) returning id`;
    const [we] = await tx`insert into workout_exercises (workout_id, exercise_id, position, rest_seconds) values (${w!.id}, ${ex!.id}, 0, 90) returning id`;
    await tx`insert into workout_sets (workout_exercise_id, position, weight_kg, reps, done) values (${we!.id}, 0, 60, 10, true)`;
    return { ex: ex!.id as string, routine: rt!.id as string, workout: w!.id as string, we: we!.id as string };
  });
  for (const table of ['programs', 'routines', 'routine_exercises', 'workouts', 'workout_exercises', 'workout_sets']) {
    assert.equal((await as(bob, (tx) => tx`select * from ${tx(table)}`)).length, 0, `Bob can't read Alice's ${table}`);
    assert.equal((await as(bob, (tx) => tx`delete from ${tx(table)} returning 1`)).length, 0, `Bob can't delete Alice's ${table}`);
  }
  assert.equal((await as(bob, (tx) => tx`select * from exercises where owner_id is not null`)).length, 0, "Bob can't see Alice's exercises");
  // Guessed ids still get nowhere: the parent must be yours, and so must a custom exercise.
  await assert.rejects(as(bob, (tx) => tx`insert into workout_exercises (workout_id, exercise_id, position, rest_seconds) select ${t.workout}, id, 0, 90 from exercises where source = 'builtin' limit 1`), "Bob can't add to Alice's workout");
  await assert.rejects(as(bob, (tx) => tx`insert into workout_sets (workout_exercise_id, position, reps) values (${t.we}, 1, 5)`), "Bob can't add sets to Alice's workout");
  await assert.rejects(as(bob, (tx) => tx`insert into workouts (date, name, routine_id) values ('2026-10-22', 'x', ${t.routine})`), "Bob can't link Alice's routine");
  await assert.rejects(
    as(bob, async (tx) => {
      const [w] = await tx`insert into workouts (date, name) values ('2026-10-22', 'Bob day') returning id`;
      await tx`insert into workout_exercises (workout_id, exercise_id, position, rest_seconds) values (${w!.id}, ${t.ex}, 0, 90)`;
    }),
    "Bob can't use Alice's custom exercise",
  );

  // Progress: weigh-ins and measurements are private too.
  await as(alice, async (tx) => {
    await tx`insert into weigh_ins (date, weight_kg) values ('2026-10-22', 80)`;
    await tx`insert into measurements (date, kind, value) values ('2026-10-22', 'waist', 84)`;
  });
  for (const table of ['weigh_ins', 'measurements']) {
    assert.equal((await as(bob, (tx) => tx`select * from ${tx(table)}`)).length, 0, `Bob can't read Alice's ${table}`);
    assert.equal((await as(bob, (tx) => tx`update ${tx(table)} set date = '2026-01-01' returning 1`)).length, 0, `Bob can't edit Alice's ${table}`);
  }
  await assert.rejects(as(bob, (tx) => tx`insert into weigh_ins (user_id, date, weight_kg) values (${alice}, '2026-10-23', 90)`), "Bob can't weigh in as Alice");

  // Health data from the phone is private too.
  await as(alice, (tx) => tx`insert into health_daily (date, kind, value, source) values ('2026-10-22', 'steps', 9000, 'apple_health')`);
  assert.equal((await as(bob, (tx) => tx`select * from health_daily`)).length, 0, "Bob can't read Alice's health data");
  await assert.rejects(as(bob, (tx) => tx`insert into health_daily (user_id, date, kind, value, source) values (${alice}, '2026-10-22', 'steps', 1, 'apple_health')`), "Bob can't write Alice's health data");

  // Family sharing. Bob looks at Alice's data (profile = Alice) before and after she shares.
  const asBobViewingAlice = <T>(fn: (tx: postgres.TransactionSql) => Promise<T>) => as(bob, fn, alice);
  await as(alice, (tx) => tx`insert into check_ins (date, mood) values ('2026-10-22', 4)`);
  assert.equal((await asBobViewingAlice((tx) => tx`select * from diary_entries`)).length, 0, 'no share: nothing of Alice is visible');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from users where id = ${alice}`)).length, 0, 'no share: not even her name');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from day_status`)).length, 0, 'no share: not her finished days');
  await assert.rejects(as(bob, (tx) => tx`insert into shares (owner_id, grantee_id, permissions) values (${alice}, ${bob}, '{food_read}')`), 'Bob cannot grant himself a share');

  await as(alice, (tx) => tx`insert into share_invites (code_hash, permissions, expires_at) values (${`${tag}-h1`}, '{food_read,progress_read}', now() + interval '1 day')`);
  await as(bob, (tx) => tx`select accept_share_invite(${`${tag}-h1`})`);
  await assert.rejects(as(bob, (tx) => tx`select accept_share_invite(${`${tag}-h1`})`), 'an invite works once');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from diary_entries`)).length, 1, 'shared food: Bob sees her diary');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from foods where owner_id is not null`)).length, 1, 'and her foods');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from weigh_ins`)).length, 1, 'shared progress: her weigh-ins');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from workouts`)).length, 0, 'training was not shared');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from check_ins`)).length, 0, 'wellbeing was not shared');
  assert.equal((await asBobViewingAlice((tx) => tx`update weigh_ins set weight_kg = 1 returning id`)).length, 0, 'shared progress is read-only');
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into diary_entries (date, meal, food_id, grams) values ('2026-10-22', 'lunch', ${aliceFood}, 5)`), 'food_read does not allow logging');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from day_status`)).length, 1, 'shared food: her finished days');
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into day_status (date) values ('2026-10-23')`), 'food_read does not allow finishing her day');
  assert.equal((await as(bob, (tx) => tx`select * from diary_entries`)).length, 0, "viewing himself, Bob doesn't get Alice's rows mixed in");
  const carol = (await app`select auth_upsert_user(${tag}, 'carol', null, 'Carol') as id`)[0]!.id as string;
  assert.equal((await as(carol, (tx) => tx`select * from diary_entries`, alice)).length, 0, "Carol wasn't invited");

  // Logging for someone: food_write.
  await as(alice, (tx) => tx`update shares set permissions = '{food_read,food_write}' where grantee_id = ${bob}`);
  await asBobViewingAlice((tx) => tx`insert into diary_entries (date, meal, food_id, grams) values ('2026-10-22', 'snacks', ${aliceFood}, 20)`);
  assert.equal((await as(alice, (tx) => tx`select * from diary_entries`)).length, 2, "Bob's entry is in Alice's diary");
  await asBobViewingAlice((tx) => tx`insert into day_status (date) values ('2026-10-23')`);
  assert.equal((await as(alice, (tx) => tx`select * from day_status`)).length, 2, 'food_write: Bob can finish her day');
  assert.equal((await asBobViewingAlice((tx) => tx`select * from weigh_ins`)).length, 0, 'progress was taken off the share');

  // Coaching: plan_write lets Bob build Alice's programs, never start them or log her workouts.
  const alicesOwn = (await as(alice, (tx) => tx`insert into programs (name) values ('Mine') returning id`))[0]!.id as string;
  await as(alice, (tx) => tx`update programs set active = false`);
  await as(alice, (tx) => tx`update programs set active = true where id = ${alicesOwn}`);
  await as(alice, (tx) => tx`update shares set permissions = '{training_read}' where grantee_id = ${bob}`);
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into programs (name) values ('Nope')`), 'training_read alone cannot plan her training');
  await as(alice, (tx) => tx`update shares set permissions = '{training_read,plan_write}' where grantee_id = ${bob}`);
  const fromBob = (await asBobViewingAlice((tx) => tx`insert into programs (name) values ('From Bob') returning id, user_id, created_by, active`))[0]!;
  assert.equal(fromBob.user_id, alice, "Bob's program is Alice's");
  assert.equal(fromBob.created_by, bob, 'and says Bob made it');
  assert.equal(fromBob.active, false);
  const day = (await asBobViewingAlice((tx) => tx`insert into routines (program_id, name, position) values (${fromBob.id}, 'Push', 0) returning id`))[0]!.id as string;
  assert.equal((await asBobViewingAlice((tx) => tx`update routines set name = 'Push A' where id = ${day} returning id`)).length, 1, 'Bob can change the days he planned');
  await assert.rejects(asBobViewingAlice((tx) => tx`update programs set active = true where id = ${fromBob.id}`), 'only Alice starts a program');
  assert.equal((await asBobViewingAlice((tx) => tx`update programs set active = false where id = ${alicesOwn} returning id`)).length, 0, 'or stops one (her own programs are out of his reach)');
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into programs (name, active) values ('Sneaky', true)`), 'a coach cannot add one already running');
  const forged = (await asBobViewingAlice((tx) => tx`insert into programs (name, created_by) values ('Forged', ${alice}) returning id, created_by`))[0]!;
  assert.equal(forged.created_by, bob, 'created_by is always whoever is signed in');
  await asBobViewingAlice((tx) => tx`delete from programs where id = ${forged.id}`);
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into workouts (date, name) values ('2026-10-22', 'Not his')`), 'plan_write never logs her workouts');
  assert.equal((await asBobViewingAlice((tx) => tx`delete from programs where id = ${alicesOwn} returning id`)).length, 0, "Bob can't delete Alice's own program");
  // Her own program's days are hers alone; his program's days are his to change.
  const herDay = (await as(alice, (tx) => tx`insert into routines (program_id, name, position) values (${alicesOwn}, 'Her day', 0) returning id`))[0]!.id as string;
  assert.equal((await asBobViewingAlice((tx) => tx`update routines set name = 'Changed' where id = ${herDay} returning id`)).length, 0, "Bob can't change her own program's days");
  assert.equal((await asBobViewingAlice((tx) => tx`delete from routines where id = ${herDay} returning id`)).length, 0, "or delete them");
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into routines (program_id, name, position) values (${alicesOwn}, 'Sneaked in', 1)`), 'or add days to her program');
  assert.equal((await asBobViewingAlice((tx) => tx`update programs set name = 'Renamed' where id = ${alicesOwn} returning id`)).length, 0, 'or rename it');
  await assert.rejects(asBobViewingAlice((tx) => tx`update programs set created_by = null where id = ${fromBob.id}`), "and can't erase that he made his");
  await as(alice, (tx) => tx`update programs set active = false where id = ${alicesOwn}`);
  await as(alice, (tx) => tx`update programs set active = true where id = ${fromBob.id}`);
  assert.equal((await asBobViewingAlice((tx) => tx`delete from programs where id = ${fromBob.id} returning id`)).length, 0, "not while she's running it");
  await as(alice, (tx) => tx`update programs set active = false where id = ${fromBob.id}`);
  await as(alice, (tx) => tx`update programs set active = true where id = ${alicesOwn}`);
  assert.equal((await asBobViewingAlice((tx) => tx`delete from programs where id = ${fromBob.id} returning id`)).length, 1, 'but can delete one he made');

  // Planning food: food_plan keeps her meal plan and suggests targets, never logs or sets her goals.
  await as(alice, (tx) => tx`update shares set permissions = '{food_read}' where grantee_id = ${bob}`);
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into meal_plan (weekday, meal, note) values (1, 'lunch', 'Salad')`), 'food_read alone cannot plan her food');
  await as(alice, (tx) => tx`update shares set permissions = '{food_read,food_plan}' where grantee_id = ${bob}`);
  const cell = (await asBobViewingAlice((tx) => tx`insert into meal_plan (weekday, meal, note, created_by) values (1, 'lunch', 'Chicken and rice', ${alice}) returning user_id, created_by`))[0]!;
  assert.equal(cell.user_id, alice, "the plan is Alice's");
  assert.equal(cell.created_by, bob, 'stamped with who made it, whatever was sent');
  await asBobViewingAlice((tx) => tx`insert into target_suggestions (kcal, protein) values (2100, 150)`);
  assert.equal((await as(alice, (tx) => tx`select kcal from target_suggestions`))[0]!.kcal, 2100, 'Alice sees the suggestion');
  await assert.rejects(asBobViewingAlice((tx) => tx`insert into diary_entries (date, meal, food_id, grams) values ('2026-10-22', 'lunch', ${aliceFood}, 5)`), 'food_plan does not log to her diary');
  assert.equal((await asBobViewingAlice((tx) => tx`update users set goal_kcal = 1000 where id = ${alice} returning id`)).length, 0, 'or change her goals');
  assert.equal((await as(carol, (tx) => tx`select * from meal_plan`, alice)).length, 0, "Carol can't see Alice's plan");
  assert.equal((await as(alice, (tx) => tx`delete from target_suggestions returning user_id`)).length, 1, 'Alice can dismiss it');
  assert.equal((await asBobViewingAlice((tx) => tx`update meal_plan set note = 'Rice and beans' where weekday = 1 returning id`)).length, 1, 'Bob can change the plan he keeps');
  await as(alice, (tx) => tx`update shares set permissions = '{food_read}' where grantee_id = ${bob}`);
  assert.equal((await asBobViewingAlice((tx) => tx`update meal_plan set note = 'Nope' where weekday = 1 returning id`)).length, 0, 'not once planning is taken away');

  // Bob leaves; nothing is visible again.
  await as(bob, (tx) => tx`delete from shares where owner_id = ${alice}`);
  assert.equal((await asBobViewingAlice((tx) => tx`select * from diary_entries`)).length, 0, 'after the share ends, nothing');

  // Saved meals and recipes are private like the diary.
  const [am] = await as(alice, (tx) => tx`insert into saved_meals (name) values ('Alice breakfast') returning id`);
  await as(alice, (tx) => tx`insert into saved_meal_items (meal_id, food_id, grams) values (${am!.id}, ${aliceFood}, 50)`);
  assert.equal((await as(bob, (tx) => tx`select * from saved_meals`)).length, 0, "Bob can't see Alice's saved meals");
  assert.equal((await as(bob, (tx) => tx`select * from saved_meal_items`)).length, 0, "or their items");
  await assert.rejects(as(bob, (tx) => tx`insert into saved_meal_items (meal_id, user_id, food_id, grams) values (${am!.id}, ${bob}, ${aliceFood}, 5)`), "Bob can't add to Alice's meal");

  // Water: Alice's own; Bob can neither see it nor add to it.
  await as(alice, (tx) => tx`insert into water_entries (date, ml) values ('2026-10-22', 500)`);
  assert.equal((await as(bob, (tx) => tx`select * from water_entries`)).length, 0, "Bob can't see Alice's water");
  await assert.rejects(as(bob, (tx) => tx`insert into water_entries (user_id, date, ml) values (${alice}, '2026-10-22', 250)`), "Bob can't log water for Alice");
  assert.equal((await as(bob, (tx) => tx`delete from water_entries returning id`)).length, 0, "or take hers back");

  // Day goals: Alice's own.
  await as(alice, (tx) => tx`insert into day_goals (user_id, date, goals) values (${alice}, '2026-10-22', '{"kcal": 2000}')`);
  assert.equal((await as(bob, (tx) => tx`select * from day_goals`)).length, 0, "Bob can't see Alice's day goals");

  // Fasts: Alice's own.
  await as(alice, (tx) => tx`insert into fasts (started_at, target_hours) values (now() - interval '2 hours', 16)`);
  assert.equal((await as(bob, (tx) => tx`select * from fasts`)).length, 0, "Bob can't see Alice's fast");
  assert.equal((await as(bob, (tx) => tx`update fasts set ended_at = now() returning id`)).length, 0, 'or end it');

  // Progress photos: only ever Alice's, with or without a share.
  await as(alice, (tx) => tx`insert into progress_photos (date, pose, image, mime) values ('2026-10-22', 'front', ${Buffer.alloc(200, 1)}, 'image/jpeg')`);
  assert.equal((await as(bob, (tx) => tx`select id from progress_photos`)).length, 0, "Bob can't see Alice's photos");
  assert.equal((await as(bob, (tx) => tx`select id from progress_photos`, alice)).length, 0, 'not even viewing her profile');
  await assert.rejects(as(bob, (tx) => tx`insert into progress_photos (user_id, date, pose, image, mime) values (${alice}, '2026-10-22', 'side', ${Buffer.alloc(200, 1)}, 'image/jpeg')`), "Bob can't add one for her");

  // Body scans: only ever Alice's, like photos.
  const outline = JSON.stringify(Array.from({ length: 20 }, (_, h) => [h, -10, 10]));
  await as(alice, (tx) => tx`insert into body_scans (date, sites, front) values ('2026-10-22', '{"waist": 80}', ${outline}::jsonb)`);
  assert.equal((await as(bob, (tx) => tx`select id from body_scans`)).length, 0, "Bob can't see Alice's body scans");
  assert.equal((await as(bob, (tx) => tx`select id from body_scans`, alice)).length, 0, 'not even viewing her profile');
  await assert.rejects(as(bob, (tx) => tx`insert into body_scans (user_id, date, sites, front) values (${alice}, '2026-10-23', '{}', ${outline}::jsonb)`), "Bob can't add one for her");

  // Alice still sees her own data.
  assert.equal((await as(alice, (tx) => tx`select * from diary_entries`)).length, 2, 'Alice sees her entries');
  assert.equal((await as(alice, (tx) => tx`select * from workout_sets`)).length, 1, 'Alice sees her sets');
  console.log('Row-level security: all checks passed.');
} finally {
  await admin`delete from users where oidc_issuer = ${tag}`;
  await Promise.all([admin.end(), app.end()]);
}
