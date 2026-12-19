-- The reset credits the Codex app server last reported for a Codex connection:
-- each credit lets the account reset its Codex limit once. reset_credit_count
-- is the reported number of credits that can still be redeemed, also 0, and
-- NULL while the answer reported none or the connection was never queried
-- with this field. reset_credit_expires_at is the ISO 8601 UTC time at which
-- the soonest expiring available credit ends; it is NULL when no listed
-- credit names an expiry, and the reported list may be shorter than the
-- count. Both columns are replaced together with the rest of the reading and
-- never changed by anything else.
ALTER TABLE codex_connection_quotas
    ADD COLUMN reset_credit_count INTEGER CHECK (reset_credit_count IS NULL OR reset_credit_count >= 0),
    ADD COLUMN reset_credit_expires_at TEXT;
