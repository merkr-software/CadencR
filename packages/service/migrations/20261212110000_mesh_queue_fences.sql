-- Fences for the mesh launch queue and the schedules that feed it
-- (docs/MESH.md, "Offline queue" and "Schedules on another machine").
--
-- Purely additive: nullable columns, or NOT NULL with a constant default.

-- Receiver: the claim that owns an idempotency key. Every later write under
-- the key (its conversation, its answer, its failure, its release) names it,
-- so a claim taken over never has its writes land.
ALTER TABLE mesh_spawn_requests ADD COLUMN claim_token TEXT;

-- Sender: a delivery holds its launch under a lease. Each write of the
-- delivery names `lease_token`; a lease past `lease_until` is taken back to
-- `waiting` by the queue's periodic pass (a row left `delivering` before
-- this column existed has none, and counts as expired).
ALTER TABLE mesh_launch_queue ADD COLUMN lease_token TEXT;
ALTER TABLE mesh_launch_queue ADD COLUMN lease_until TEXT;
-- Delivered while its first prompt was still starting there: since when its
-- final outcome is asked for. NULL once known (or never pending).
ALTER TABLE mesh_launch_queue ADD COLUMN outcome_pending_since TEXT;

-- Bumped by every edit and every pause or resume: a run claimed before it
-- no longer matches, and queues nothing.
ALTER TABLE schedules ADD COLUMN revision INTEGER NOT NULL DEFAULT 0;
-- The machine a timer run chose (Auto included, this machine included),
-- written before it runs: a run retried after a crash goes there again.
ALTER TABLE schedules ADD COLUMN run_occurrence TEXT;
ALTER TABLE schedules ADD COLUMN run_revision INTEGER;
ALTER TABLE schedules ADD COLUMN run_node_id TEXT;
