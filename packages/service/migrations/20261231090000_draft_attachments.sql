-- The files attached to a conversation's unsent prompt. Its text is a feature
-- setting; those are read whole each time a conversation opens, so the files,
-- up to 20 MB each, are kept apart. `client_id` is the id the composer gave it.
CREATE TABLE draft_attachments (
    id INTEGER PRIMARY KEY,
    feature_id INTEGER NOT NULL REFERENCES features(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    kind TEXT NOT NULL,
    data BLOB NOT NULL,
    UNIQUE (feature_id, client_id)
);
