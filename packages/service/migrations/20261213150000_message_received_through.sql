-- How far the responder's transcript had got when its agent took a message
-- in, as the agent said itself. The answer to that message is what the agent
-- wrote after both the message and this point, not the end of the turn it was
-- queued behind. NULL for a receipt recovered after a restart, or recorded
-- before this column existed.
ALTER TABLE agent_messages ADD COLUMN received_through INTEGER;
