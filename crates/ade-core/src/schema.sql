PRAGMA journal_mode=WAL;
PRAGMA synchronous=NORMAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS state (workspace TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(workspace,key));
CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, workspace TEXT NOT NULL, session TEXT NOT NULL, status TEXT NOT NULL, created INTEGER NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, run TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS comments (run TEXT NOT NULL, path TEXT NOT NULL, version TEXT NOT NULL, line INTEGER NOT NULL, text TEXT NOT NULL, ts INTEGER NOT NULL);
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
PRAGMA user_version=1;
