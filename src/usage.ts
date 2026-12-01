import { PoolClient } from "pg";
import { Identity } from "./auth";
import { isDeveloper, RoleRule, resolveAttempts } from "./roles";

const SPEND_LOCK = 184201;

export type UnavailableReason = "DAILY_LIMIT_REACHED" | "CREDIT_EXHAUSTED" | null;

export async function findOrCreateUser(client: PoolClient, identity: Identity): Promise<string> {
  const result = await client.query(
    `INSERT INTO users (google_sub)
     VALUES ($1)
     ON CONFLICT (google_sub) WHERE google_sub IS NOT NULL
     DO UPDATE SET last_seen_at = now()
     RETURNING user_id`,
    [identity.sub],
  );
  return result.rows[0].user_id as string;
}

export async function loadRules(client: PoolClient): Promise<RoleRule[]> {
  const result = await client.query(
    `SELECT match_type, match_value, role, attempts_per_day, expires_at
     FROM role_rules
     ORDER BY created_at DESC`,
  );
  return result.rows.map((row) => ({
    matchType: row.match_type,
    matchValue: row.match_value,
    role: row.role as string,
    attemptsPerDay: Number(row.attempts_per_day),
    expiresAt: row.expires_at ? new Date(row.expires_at) : null,
  }));
}

/** A developer who has signed in is kept when older account ids are cleared. */
export async function retainDeveloper(client: PoolClient, userId: string): Promise<void> {
  await client.query("UPDATE users SET retained = true WHERE user_id = $1 AND retained IS NOT TRUE", [userId]);
}

export async function sweepStaleHolds(client: PoolClient, staleHoldSeconds: number): Promise<void> {
  await client.query(
    `UPDATE generations
     SET status = 'failed', outcome = 'AI_TIMEOUT', cost = cost_reserved, updated_at = now()
     WHERE status = 'held' AND held_at < now() - ($1::int * interval '1 second')`,
    [staleHoldSeconds],
  );
}

export async function attemptsUsed(client: PoolClient, userId: string, day: string): Promise<number> {
  const result = await client.query(
    `SELECT count(*)::int AS used
     FROM generations
     WHERE user_id = $1 AND day = $2 AND status IN ('held', 'success', 'failed')`,
    [userId, day],
  );
  return result.rows[0].used as number;
}

async function spendToday(client: PoolClient, day: string): Promise<number> {
  const result = await client.query(
    `SELECT (
       COALESCE(SUM(cost), 0) + COALESCE(SUM(cost_reserved) FILTER (WHERE status = 'held'), 0)
     )::text AS spend
     FROM generations
     WHERE day = $1`,
    [day],
  );
  return Number(result.rows[0].spend);
}

export async function reserveAttempt(
  client: PoolClient,
  input: {
    userId: string;
    day: string;
    limit: number;
    estimate: number;
    ceiling: number;
    staleHoldSeconds: number;
    unlimited: boolean;
    skipUserLimit?: boolean;
  },
): Promise<{ ok: true; generationId: string } | { ok: false; code: "RATE_LIMITED" | "DAILY_LIMIT_REACHED" }> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [SPEND_LOCK]);
    await sweepStaleHolds(client, input.staleHoldSeconds);
    await client.query("SELECT user_id FROM users WHERE user_id = $1 FOR UPDATE", [input.userId]);
    const used = await attemptsUsed(client, input.userId, input.day);
    if (!input.unlimited && !input.skipUserLimit && used >= input.limit) {
      await client.query("ROLLBACK");
      return { ok: false, code: "RATE_LIMITED" };
    }
    const spend = await spendToday(client, input.day);
    if (!input.unlimited && spend + input.estimate > input.ceiling + 1e-9) {
      await client.query("ROLLBACK");
      return { ok: false, code: "DAILY_LIMIT_REACHED" };
    }
    const inserted = await client.query(
      `INSERT INTO generations (user_id, day, status, cost_reserved)
       VALUES ($1, $2, 'held', $3)
       RETURNING id`,
      [input.userId, input.day, input.estimate],
    );
    await client.query("COMMIT");
    return { ok: true, generationId: inserted.rows[0].id as string };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function settleAttempt(
  client: PoolClient,
  input: {
    generationId: string;
    status: "success" | "failed" | "released";
    outcome: string;
    cost: number | null;
    durationMs: number;
  },
): Promise<void> {
  await client.query(
    `UPDATE generations
     SET status = $2::generation_status,
         outcome = $3,
         cost = $4,
         cost_reserved = CASE WHEN $2::generation_status = 'released' THEN 0 ELSE cost_reserved END,
         duration_ms = $5,
         updated_at = now()
     WHERE id = $1`,
    [input.generationId, input.status, input.outcome, input.cost, input.durationMs],
  );
}

export async function usageSnapshot(
  client: PoolClient,
  input: {
    userId: string;
    day: string;
    limit: number;
    ceiling: number;
    creditExhausted: boolean;
    staleHoldSeconds: number;
    unlimited: boolean;
    skipUserLimit?: boolean;
  },
): Promise<{ attemptsRemaining: number; serviceAvailable: boolean; unavailableReason: UnavailableReason }> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [SPEND_LOCK]);
    await sweepStaleHolds(client, input.staleHoldSeconds);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
  const used = await attemptsUsed(client, input.userId, input.day);
  const spend = await spendToday(client, input.day);
  const ceilingReached = !input.unlimited && spend + 1e-9 >= input.ceiling;
  let unavailableReason: UnavailableReason = null;
  if (ceilingReached) unavailableReason = "DAILY_LIMIT_REACHED";
  else if (input.creditExhausted) unavailableReason = "CREDIT_EXHAUSTED";
  return {
    attemptsRemaining: input.unlimited || input.skipUserLimit ? 1 : Math.max(0, input.limit - used),
    serviceAvailable: unavailableReason === null,
    unavailableReason,
  };
}

export function limitFor(rules: RoleRule[], identity: Identity, fallback: number): number {
  return resolveAttempts(rules, identity.email, identity.hd, fallback);
}

export function developerAccess(rules: RoleRule[], identity: Identity): boolean {
  return isDeveloper(rules, identity.email, identity.hd);
}

export async function anonymiseExpired(client: PoolClient): Promise<number> {
  const result = await client.query(
    `UPDATE users
     SET google_sub = NULL, anonymised_at = now()
     WHERE google_sub IS NOT NULL
       AND retained IS NOT TRUE
       AND last_seen_at < now() - interval '90 days'`,
  );
  await client.query("DELETE FROM presented_tokens WHERE expires_at <= now()");
  return result.rowCount || 0;
}
