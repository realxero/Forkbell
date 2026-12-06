import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { connect, withRequestUser } from '@forkbell/db';
import { sql } from 'drizzle-orm';
import { env } from './env.ts';
import { authRoutes, requireUser, type AppEnv } from './auth.ts';
import { diaryRoutes } from './routes/diary.ts';
import { foodRoutes } from './routes/foods.ts';
import { meRoutes } from './routes/me.ts';
import { exerciseRoutes } from './routes/exercises.ts';
import { workoutRoutes } from './routes/workouts.ts';
import { programRoutes, routineRoutes } from './routes/programs.ts';
import { progressRoutes } from './routes/progress.ts';
import { healthRoutes } from './routes/health.ts';
import { bellRoutes } from './routes/bell.ts';
import { mediaRoutes, prefetchPictures } from './media.ts';
import { shareRoutes } from './routes/shares.ts';
import { mealRoutes, recipeRoutes } from './routes/meals.ts';
import { aiRoutes } from './routes/ai.ts';
import { wellbeingRoutes } from './routes/wellbeing.ts';
import { stretchRoutes } from './routes/stretches.ts';
import { exportRoutes } from './routes/export.ts';
import { shortcutRoutes } from './routes/shortcuts.ts';
import { photoRoutes } from './routes/photos.ts';
import { bodyScanRoutes } from './routes/body-scans.ts';
import { recipeImportRoutes } from './routes/recipe-import.ts';
import { planRoutes } from './routes/plans.ts';
import { mcpRoutes } from './routes/mcp.ts';
import { importRoutes } from './routes/import.ts';
import { accountRoutes } from './routes/account.ts';
import { BUILD } from '@forkbell/shared';
import { postgresCode, refusalFor, loggable } from './db-errors.ts';

const database = connect(env.databaseUrl);
const app = new Hono();

// Enforced: no plugins, no <base> rewrites, no framing, forms post only here.
// Report-only: the full lockdown, logged in the browser console without blocking.
// ponytail: enforce the report-only set once a week of use shows no violations
// (the form page's pose model is the one to watch: wasm and workers).
app.use(
  '*',
  secureHeaders({
    contentSecurityPolicy: { objectSrc: ["'none'"], baseUri: ["'self'"], frameAncestors: ["'none'"], formAction: ["'self'"] },
    contentSecurityPolicyReportOnly: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'blob:', 'https:'],
      mediaSrc: ["'self'", 'data:', 'blob:'],
      fontSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      workerSrc: ["'self'", 'blob:'],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
      formAction: ["'self'"],
    },
  }),
);
// Every answer says which version it came from: curl -sI https://forkbell… | grep forkbell
app.use('*', async (c, next) => {
  await next();
  c.header('x-forkbell-version', BUILD.version + (BUILD.commit ? `+${BUILD.commit.slice(0, 7)}` : ''));
});
// Bodies are read whole before they're checked, so cap their size first: sign-in
// takes a few fields; the API's biggest is a food-history import (up to 20,000
// lines) or a photo of about 4 MB sent as text.
const tooBig = (c: Context) => c.json({ error: 'That’s more than the server takes in one go.' }, 413);
app.use('/auth/*', bodyLimit({ maxSize: 64 * 1024, onError: tooBig }));
app.use('/api/*', bodyLimit({ maxSize: 16 * 1024 * 1024, onError: tooBig }));
app.use('/mcp/*', bodyLimit({ maxSize: 16 * 1024 * 1024, onError: tooBig }));
app.use('/mcp', bodyLimit({ maxSize: 16 * 1024 * 1024, onError: tooBig }));
// Only needed in development, when Expo's web server runs on another port.
if (env.appUrl !== env.publicUrl) {
  app.use('/api/*', cors({ origin: env.appUrl, credentials: true }));
  app.use('/auth/*', cors({ origin: env.appUrl, credentials: true }));
}

// A promise that fails with no one listening would stop the whole server (Node's
// default). Log it instead, so one broken request can't take Forkbell down.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection (the server keeps running):', reason);
});

app.get('/healthz', (c) => c.json({ ok: true, version: BUILD.version, commit: BUILD.commit, build: BUILD.buildNumber, builtAt: BUILD.builtAt }));
app.route('/auth', authRoutes(database.db));

// Exercise pictures: public, so they're mounted before the signed-in API.
app.route('/api/media', mediaRoutes());

const api = new Hono<AppEnv>();
api.use('*', requireUser(database.db));

// Viewing someone who shared with you: which routes allow it, and with which permission.
const SHAREABLE: [prefix: string, read: string, write: string | null][] = [
  ['/api/diary', 'food_read', 'food_write'],
  ['/api/foods', 'food_read', 'food_write'],
  ['/api/meals', 'food_read', 'food_write'],
  ['/api/recipes', 'food_read', 'food_write'],
  ['/api/workouts', 'training_read', null],
  ['/api/exercises', 'training_read', null],
  // A coach (plan_write) can build programs; logged workouts stay yours alone.
  ['/api/programs', 'training_read', 'plan_write'],
  ['/api/routines', 'training_read', 'plan_write'],
  // A food coach (food_plan) keeps a meal plan and suggests targets; logging stays food_write.
  ['/api/plans', 'food_read', 'food_plan'],
  ['/api/progress', 'progress_read', null],
  ['/api/wellbeing', 'wellbeing_read', null],
];
api.use('*', async (c, next) => {
  const userId = c.get('userId');
  const want = c.req.header('x-forkbell-profile');
  const rule = SHAREABLE.find(([p]) => c.req.path === p || c.req.path.startsWith(`${p}/`));
  let profileId = userId;
  // Anything else (your account, Bell, sharing itself) is always about you.
  if (want && want !== userId && rule) {
    if (!/^[0-9a-f-]{36}$/i.test(want)) return c.json({ error: 'Unknown profile.' }, 400);
    const perm = c.req.method === 'GET' ? rule[1] : rule[2];
    if (!perm) return c.json({ error: 'You can view this, but only they can change it.' }, 403);
    const ok = await withRequestUser(userId, () =>
      database.asUser(want, async (tx) => ((await tx.execute(sql`select may(${perm}) as ok`)) as unknown as { ok: boolean }[])[0]?.ok === true),
    );
    if (!ok) return c.json({ error: 'They haven’t shared this with you.' }, 403);
    profileId = want;
  }
  c.set('profileId', profileId);
  return withRequestUser(userId, () => next());
});
api.route('/me/security', accountRoutes(database));
api.route('/me', meRoutes(database));
api.route('/diary', diaryRoutes(database));
api.route('/foods', foodRoutes(database));
api.route('/exercises', exerciseRoutes(database));
api.route('/workouts', workoutRoutes(database));
api.route('/programs', programRoutes(database));
api.route('/routines', routineRoutes(database));
api.route('/plans', planRoutes(database));
api.route('/progress', progressRoutes(database));
api.route('/health', healthRoutes(database));
api.route('/shares', shareRoutes(database));
api.route('/meals', mealRoutes(database));
api.route('/ai', aiRoutes(database));
// Before /recipes: reading a recipe from a link, Mealie or text (a preview; saving uses /recipes).
api.route('/recipes/import', recipeImportRoutes(database));
api.route('/recipes', recipeRoutes(database));
api.route('/wellbeing', wellbeingRoutes(database));
api.route('/stretches', stretchRoutes());
api.route('/export', exportRoutes(database));
// Progress photos: always yours only (not in SHAREABLE, and the database checks too).
api.route('/photos', photoRoutes(database));
api.route('/body-scans', bodyScanRoutes(database));
// Importing workouts from Strong, Hevy or FitNotes (your own account only).
api.route('/import', importRoutes(database));

// Bell reads data through the same routes as the app, as the signed-in person.
// This copy of the API is never served; only Bell's tools call it, in-process.
const internalApi = new Hono<AppEnv>();
internalApi.use('*', async (c, next) => {
  c.set('userId', c.req.header('x-forkbell-user')!);
  c.set('profileId', c.req.header('x-forkbell-user')!);
  await next();
});
internalApi.route('/api/diary', diaryRoutes(database));
internalApi.route('/api/foods', foodRoutes(database));
internalApi.route('/api/exercises', exerciseRoutes(database));
internalApi.route('/api/workouts', workoutRoutes(database));
internalApi.route('/api/progress', progressRoutes(database));
internalApi.route('/api/wellbeing', wellbeingRoutes(database));
internalApi.route('/api/me', meRoutes(database));
const internal = async (path: string, userId: string, init?: { method: string; body: unknown }) => {
  const res = await internalApi.request(path, {
    method: init?.method ?? 'GET',
    headers: { 'x-forkbell-user': userId, ...(init ? { 'content-type': 'application/json' } : {}) },
    ...(init ? { body: JSON.stringify(init.body) } : {}),
  });
  const data = await res.json();
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data;
};
api.route('/bell', bellRoutes(database, internal));
// Siri and Shortcuts ask Bell through this in-process copy, as the key's owner.
internalApi.route('/api/bell', bellRoutes(database, internal));
api.route('/shortcuts', shortcutRoutes(database, internal));
app.route('/api', api);
// AI apps (Claude Desktop and others) over the Model Context Protocol, with their own keys.
app.route('/mcp', mcpRoutes(database, internal));
// An /api path this server doesn't have (often: the app is newer than the server)
// answers in JSON, instead of falling through to the web app's page below.
app.all('/api/*', (c) => c.json({ error: 'Your Forkbell server doesn’t have this yet. Update the server to the same version as the app.' }, 404));

app.onError((err, c) => {
  // A write the database will never accept: say so (4xx), so the phone's outbox
  // drops it instead of retrying it, and everything queued after it, forever.
  const refused = refusalFor(err);
  if (refused) {
    console.warn(`refused ${c.req.method} ${c.req.path}: Postgres ${postgresCode(err)} (${refused.status})`);
    return c.json({ error: refused.error }, refused.status);
  }
  console.error(`${c.req.method} ${c.req.path}:`, loggable(err));
  return c.json({ error: 'Something went wrong on the server. Check its log.' }, 500);
});

// The exported web app, served from the same origin so sign-in cookies just work.
if (env.webDir) {
  const root = path.resolve(env.webDir);
  // Every file of the web app, so the service worker can keep all of it for offline use.
  const assets = (await readdir(root, { recursive: true, withFileTypes: true }))
    .filter((f) => f.isFile() && !f.name.endsWith('.map') && f.name !== 'sw.js')
    .map((f) => '/' + path.relative(root, path.join(f.parentPath, f.name)).split(path.sep).join('/'))
    // The Form check page (with ~20 MB of pose model code) loads only when you use it.
    .filter((p) => !p.startsWith('/form/'));
  app.get('/sw-assets.json', (c) => {
    c.header('cache-control', 'no-store');
    return c.json(assets);
  });
  // The service worker must never be cached by the browser, or updates stall.
  const sw = await readFile(path.join(root, 'sw.js'), 'utf8').catch(() => null);
  if (sw)
    app.get('/sw.js', (c) => {
      c.header('cache-control', 'no-store');
      c.header('content-type', 'text/javascript; charset=utf-8');
      return c.body(sw);
    });
  // The page itself (/, /index.html and every client-side route) is always checked
  // with the server, so a new version shows on the next load; the hashed app files
  // it points at never change and can be kept.
  const index = await readFile(path.join(root, 'index.html'), 'utf8');
  const page = (c: Context) => {
    c.header('cache-control', 'no-cache');
    return c.html(index);
  };
  app.get('/', page);
  app.get('/index.html', page);
  // The Form check page is checked with the server each time too, so changes to it show.
  app.use('/form/*', async (c, next) => {
    await next();
    if (c.req.path.endsWith('.html') || c.req.path.endsWith('/form/')) c.header('cache-control', 'no-cache');
  });
  app.use('*', serveStatic({ root }));
  // A missing file (an old page asking for an old build's script) is a plain 404,
  // not the page: a page where a script should be breaks with a confusing error.
  app.get('*', (c) => (/\.[a-z0-9]{1,8}$/i.test(c.req.path) ? c.text('Not found', 404) : page(c))); // client-side routes
}

serve({ fetch: app.fetch, port: env.port }, (info) => {
  const ways = [env.oidc && `single sign-on (${env.oidc.name})`, env.password.enabled && `passwords (sign-up ${env.password.signup})`].filter(Boolean).join(' and ');
  console.log(`Forkbell ${BUILD.version}${BUILD.commit ? ` (${BUILD.commit.slice(0, 7)})` : ''} on :${info.port}, sign-in with ${ways}`);
  // Not essential, and never in the way: errors are logged and the server carries on.
  void prefetchPictures().catch((e) => console.error('exercise pictures:', e));
});
