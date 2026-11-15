-- 009_s1_run_requests_view — which request does a workflow run belong to?
--
-- s1_requests.run_id is the run that CREATED the request. A reply from the
-- reporter starts a second run for the same request (follow-up), and that run
-- can stop for a human decision too. Joining hitl_tasks to s1_requests on
-- run_id missed those tasks: the queue showed "no request" and the request
-- page had no decision form (found in the first real-mailbox test,
-- 15 November 2026).
--
-- The follow-up run records its request in the output of its first step
-- (prepare or merge_followup: {"output": {"requestId": ...}}). This view puts
-- both sources behind one name, so every query uses the same rule.

CREATE VIEW s1_run_requests AS
  SELECT r.tenant_id, r.run_id, r.id AS request_id
    FROM s1_requests r
   WHERE r.run_id IS NOT NULL
  UNION
  SELECT wr.tenant_id, ws.run_id, ws.output -> 'output' ->> 'requestId' AS request_id
    FROM workflow_steps ws
    JOIN workflow_runs wr ON wr.id = ws.run_id
   WHERE ws.step_name IN ('prepare', 'merge_followup')
     AND ws.status = 'succeeded'
     AND ws.output -> 'output' ->> 'requestId' IS NOT NULL;
