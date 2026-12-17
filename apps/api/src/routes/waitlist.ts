import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/d1';
import { Hono } from 'hono';
import { z } from 'zod';
import { apiEnvelope } from '@yastr/ontology';
import { waitlistSignups } from '../db/schema.js';
import type { AppContextEnv } from '../env.js';
import { randomId } from '../lib/crypto.js';

const WaitlistInputSchema = z.object({
  email: z.string().trim().email().max(254),
  source: z.string().trim().min(1).max(64).optional(),
});

export const waitlistRoutes = new Hono<AppContextEnv>();

waitlistRoutes.post('/waitlist', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = WaitlistInputSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: 'Please enter a valid work email address', details: parsed.error.flatten() },
      400,
    );
  }

  const email = parsed.data.email.toLowerCase();
  const source = parsed.data.source ?? 'landing';
  const rawUa = c.req.header('user-agent');
  const userAgent = rawUa ? rawUa.slice(0, 256) : null;
  const db = drizzle(c.env.DB);

  const existing = await db
    .select({ id: waitlistSignups.id })
    .from(waitlistSignups)
    .where(eq(waitlistSignups.email, email))
    .limit(1);

  if (existing.length > 0) {
    return c.json(
      apiEnvelope(
        {
          registered: true,
          already_registered: true,
        },
        null,
      ),
      200,
    );
  }

  const id = randomId('wl');
  const createdAt = new Date().toISOString();

  await db
    .insert(waitlistSignups)
    .values({
      id,
      email,
      source,
      userAgent,
      createdAt,
    })
    .onConflictDoNothing({ target: waitlistSignups.email });

  return c.json(
    apiEnvelope(
      {
        registered: true,
        already_registered: false,
      },
      null,
    ),
    201,
  );
});
