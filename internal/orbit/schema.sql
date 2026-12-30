-- Additive extension. All existing ledger tables stay readable by the v1 rollback service.
CREATE TABLE IF NOT EXISTS customer_groups(
 name text PRIMARY KEY,
 discount bigint NOT NULL CHECK(discount BETWEEN 1 AND 100),
 rpm bigint NOT NULL CHECK(rpm>0),
 concurrency bigint NOT NULL CHECK(concurrency>0),
 models text[] NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS memberships(
 uid bigint PRIMARY KEY REFERENCES accounts(id),
 group_name text NOT NULL REFERENCES customer_groups(name)
);
CREATE TABLE IF NOT EXISTS route_rules(
 channel text PRIMARY KEY REFERENCES channels(id),
 weight bigint NOT NULL DEFAULT 1 CHECK(weight BETWEEN 1 AND 10000),
 groups text[] NOT NULL DEFAULT '{}',
 mapping jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(mapping)='object')
);

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS email_verified_at bigint;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS created_at bigint;
ALTER TABLE accounts ALTER COLUMN created_at SET DEFAULT (extract(epoch from clock_timestamp()) * 1000)::bigint;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_login_at bigint;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS last_login_ip text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS low_notice_at bigint;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS totp_secret text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS totp_step bigint;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE applications ADD COLUMN IF NOT EXISTS email_verified_at bigint;
CREATE UNIQUE INDEX IF NOT EXISTS accounts_email_unique ON accounts(lower(email));
CREATE UNIQUE INDEX IF NOT EXISTS applications_email_unique ON applications(lower(email));
CREATE TABLE IF NOT EXISTS identity_policy (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 fingerprint text NOT NULL,
 registration boolean NOT NULL DEFAULT true,
 review boolean NOT NULL DEFAULT false,
 domains text[] NOT NULL DEFAULT '{}',
 blocked text[] NOT NULL DEFAULT ARRAY['mailinator.com','yopmail.com','guerrillamail.com','10minutemail.com','tempmail.com'],
 default_group text REFERENCES customer_groups(name)
);
CREATE TABLE IF NOT EXISTS login_events(
 event_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 uid bigint REFERENCES accounts(id),ts bigint NOT NULL,ip text NOT NULL,method text NOT NULL,success boolean NOT NULL
);
CREATE INDEX IF NOT EXISTS login_events_uid ON login_events(uid,event_id DESC);
CREATE INDEX IF NOT EXISTS login_events_age ON login_events(ts);
CREATE TABLE IF NOT EXISTS recovery_codes(
 uid bigint REFERENCES accounts(id),digest text NOT NULL, PRIMARY KEY(uid,digest)
);

-- One row survives restarts. Once installed, deleting an account cannot reopen setup.
CREATE TABLE IF NOT EXISTS installation (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 installed_at bigint,
 site_name text NOT NULL DEFAULT '良策API',
 contact_email text,
 token_hash text,
 token_expires bigint,
 CHECK(installed_at IS NULL OR (token_hash IS NULL AND token_expires IS NULL))
);
ALTER TABLE installation ALTER COLUMN site_name SET DEFAULT '良策API';
INSERT INTO installation(singleton) VALUES(true) ON CONFLICT DO NOTHING;
-- Upgrade previous defaults while keeping custom platform names.
UPDATE installation SET site_name='良策API' WHERE site_name IN ('Orbit API','良策 API');
INSERT INTO identity_policy(fingerprint) VALUES('') ON CONFLICT DO NOTHING;
