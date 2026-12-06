// Body scans: the outlines from a LiDAR scan, one per day, for drawing one
// over another. Only ever yours (like progress photos): read as you, and
// row-level security refuses anyone else. Bell never sees them; the
// measurements themselves are saved as ordinary measurements.
import { Hono } from 'hono';
import { asc, eq, sql } from 'drizzle-orm';
import { bodyScans, type connect } from '@forkbell/db';
import { bodyScanSchema, dateSchema, type SavedBodyScan } from '@forkbell/shared';
import type { AppEnv } from '../auth.ts';

export function bodyScanRoutes({ asUser }: ReturnType<typeof connect>) {
  const r = new Hono<AppEnv>();

  r.get('/', async (c) => {
    const rows = await asUser(c.get('userId'), (tx) =>
      tx.select({ id: bodyScans.id, date: bodyScans.date, sites: bodyScans.sites, front: bodyScans.front, side: bodyScans.side }).from(bodyScans).orderBy(asc(bodyScans.date)),
    );
    return c.json({ scans: rows as SavedBodyScan[] });
  });

  // One per day: a second scan the same day replaces the first.
  r.put('/', async (c) => {
    const p = bodyScanSchema.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: p.error.issues[0]?.message ?? 'Check the scan.' }, 400);
    const { date, sites, front, side } = p.data;
    const [row] = await asUser(c.get('userId'), (tx) =>
      tx
        .insert(bodyScans)
        .values({ date, sites, front, side } as typeof bodyScans.$inferInsert)
        .onConflictDoUpdate({ target: [bodyScans.userId, bodyScans.date], set: { sites, front, side, createdAt: sql`now()` } })
        .returning({ id: bodyScans.id }),
    );
    return c.json({ id: row!.id });
  });

  r.delete('/:date', async (c) => {
    const date = c.req.param('date');
    if (!dateSchema.safeParse(date).success) return c.json({ error: 'Not found.' }, 404);
    const gone = await asUser(c.get('userId'), (tx) => tx.delete(bodyScans).where(eq(bodyScans.date, date)).returning({ id: bodyScans.id }));
    return gone.length ? c.json({ ok: true }) : c.json({ error: 'Not found.' }, 404);
  });

  return r;
}
