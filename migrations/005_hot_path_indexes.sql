-- The stale-hold sweep runs on every quota and generate call while holding the spend lock.
-- generations is never pruned, so without this index each sweep reads the whole table.
CREATE INDEX IF NOT EXISTS generations_held_at ON generations (held_at) WHERE status = 'held';

-- Sign-in and the nightly job delete expired replay hashes by expiry time.
CREATE INDEX IF NOT EXISTS presented_tokens_expires_at ON presented_tokens (expires_at);
