-- Coders security fixes H2 + H4: session revocation + TOTP replay guard.
--
-- session_version: bumped by "logout everywhere" and by password
-- changes; session tokens carry the version, so old tokens die.
-- two_factor_last_step: the 30-second TOTP step of the last accepted
-- code; a code matching the same step is a replay and is rejected.
alter table users add column if not exists session_version integer not null default 0;
alter table users add column if not exists two_factor_last_step bigint;
