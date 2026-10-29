-- 005_fix_baseline_urgency — the original CHECK made extraction impossible
-- while a request was still `new`.
--
-- Baseline means "no extraction has happened yet", which is exactly when
-- description_normalized is NULL. Once the model or a rule has spoken, the
-- source may be rule/model/human regardless of the domain status.
--
-- Rollback (manual): DROP CONSTRAINT s1_requests_baseline_urgency;
--                   ADD CONSTRAINT s1_requests_baseline_urgency
--                   CHECK (status <> 'new' OR urgency_source = 'none');

ALTER TABLE s1_requests DROP CONSTRAINT s1_requests_baseline_urgency;

ALTER TABLE s1_requests
  ADD CONSTRAINT s1_requests_baseline_urgency
  CHECK (urgency_source <> 'none' OR description_normalized IS NULL);
