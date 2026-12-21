CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS state (workspace TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(workspace,key));
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    run TEXT NOT NULL,
    path TEXT NOT NULL,
    version TEXT NOT NULL,
    scope TEXT NOT NULL,
    side TEXT,
    line INTEGER,
    end_line INTEGER,
    author TEXT NOT NULL DEFAULT 'Você',
    author_kind TEXT NOT NULL DEFAULT 'user',
    text TEXT NOT NULL,
    snippet TEXT,
    delivery TEXT NOT NULL DEFAULT 'pending',
    sent_at INTEGER,
    sent_run_id TEXT,
    resolution TEXT NOT NULL DEFAULT 'open',
    resolved_at INTEGER,
    resolved_by TEXT,
    ts INTEGER NOT NULL,
    updated_at INTEGER,
    legacy INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS comment_replies (
    id TEXT PRIMARY KEY,
    comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
    author TEXT NOT NULL DEFAULT 'Você',
    author_kind TEXT NOT NULL DEFAULT 'user',
    text TEXT NOT NULL,
    ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comment_run_path ON comments(run, path, ts ASC);
CREATE INDEX IF NOT EXISTS comment_run ON comments(run, ts ASC);
CREATE INDEX IF NOT EXISTS comment_reply_parent ON comment_replies(comment_id, ts ASC);
CREATE INDEX IF NOT EXISTS event_run ON events(run,seq);
CREATE INDEX IF NOT EXISTS run_workspace ON runs(workspace,created DESC);
CREATE INDEX IF NOT EXISTS run_session ON runs(session,created DESC);
CREATE INDEX IF NOT EXISTS active_run ON runs(status);
CREATE TABLE IF NOT EXISTS session_labels (
    workspace TEXT NOT NULL,
    session TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    pinned INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (workspace,session)
);
CREATE TRIGGER IF NOT EXISTS session_reopen AFTER INSERT ON runs
BEGIN
    UPDATE session_labels SET archived=0
    WHERE workspace=NEW.workspace AND session=NEW.session AND archived=1;
END;
