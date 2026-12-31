-- A new conversation exists from the moment its screen opens, but belongs to
-- its project for good only once its first prompt is sent. Until then its
-- status is 'provisional': every list asks for 'active' or 'archived'
-- conversations, so none shows it. 'draft' is taken: the triggers below turn
-- that legacy status into 'active'.
DROP TRIGGER IF EXISTS features_status_insert_check;
CREATE TRIGGER features_status_insert_check
BEFORE INSERT ON features
FOR EACH ROW
WHEN NEW.status NOT IN ('active', 'archived', 'provisional', 'draft')
BEGIN
    SELECT RAISE(ABORT, 'features.status must be active, archived or provisional');
END;

DROP TRIGGER IF EXISTS features_status_update_check;
CREATE TRIGGER features_status_update_check
BEFORE UPDATE OF status ON features
FOR EACH ROW
WHEN NEW.status NOT IN ('active', 'archived', 'provisional', 'draft')
BEGIN
    SELECT RAISE(ABORT, 'features.status must be active, archived or provisional');
END;

-- When the project of a provisional conversation was last changed. NULL while
-- it keeps the one it was opened with.
ALTER TABLE features ADD COLUMN project_chosen_at TEXT;

-- They are few among all the conversations, and read across every project.
CREATE INDEX idx_features_provisional ON features(id) WHERE status = 'provisional';
