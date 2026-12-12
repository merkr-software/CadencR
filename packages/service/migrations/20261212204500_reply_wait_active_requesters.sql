-- Archive cancellation looks up active requests by parent, independently of
-- the responder index used when a child ends its turn.
CREATE INDEX IF NOT EXISTS idx_agent_session_reply_waits_active_requester
ON agent_session_reply_waits(requester_session_id)
WHERE status IN ('pending', 'armed') AND delivery_claim_token IS NULL;
