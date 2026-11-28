-- A4CHAND — Postgres schema (Neon free tier in production, local Postgres 16 for dev).
-- Run automatically on server start (db.js). Safe to re-run: all IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS users (
  username      TEXT PRIMARY KEY,
  display_name  TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  bio           TEXT NOT NULL DEFAULT '',
  avatar_url    TEXT NOT NULL DEFAULT '',
  role          TEXT NOT NULL DEFAULT 'user',   -- 'user' | 'admin'
  verified      BOOLEAN NOT NULL DEFAULT FALSE, -- blue verified tick (admin)
  approved      BOOLEAN NOT NULL DEFAULT FALSE, -- admin must approve new accounts
  banned        BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    BIGINT NOT NULL,
  last_seen     BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  username   TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(username);

CREATE TABLE IF NOT EXISTS contacts (
  owner        TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  username     TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  added_at     BIGINT NOT NULL,
  PRIMARY KEY (owner, username)
);

CREATE TABLE IF NOT EXISTS messages (
  id                     TEXT PRIMARY KEY,
  chat_id                TEXT NOT NULL,  -- 'alice|bob' (sorted) or 'group:<id>'
  sender                 TEXT REFERENCES users(username) ON DELETE SET NULL,
  type                   TEXT NOT NULL,  -- text | image | video | gift
  text                   TEXT NOT NULL DEFAULT '',
  media_url              TEXT NOT NULL DEFAULT '',
  gift                   TEXT NOT NULL DEFAULT '',
  view_once              BOOLEAN NOT NULL DEFAULT FALSE,
  auto_reply             BOOLEAN NOT NULL DEFAULT FALSE,
  deleted_for_everyone   BOOLEAN NOT NULL DEFAULT FALSE,
  viewed_by              TEXT[] NOT NULL DEFAULT '{}',
  read_by                TEXT[] NOT NULL DEFAULT '{}',
  deleted_for            TEXT[] NOT NULL DEFAULT '{}',
  created_at             BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender, created_at);

CREATE TABLE IF NOT EXISTS groups (
  id           TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  avatar_url   TEXT NOT NULL DEFAULT '',
  created_by   TEXT REFERENCES users(username) ON DELETE SET NULL,
  community_id TEXT,
  created_at   BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS group_members (
  group_id  TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  username  TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  is_admin  BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (group_id, username)
);

CREATE TABLE IF NOT EXISTS communities (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by  TEXT REFERENCES users(username) ON DELETE SET NULL,
  created_at  BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS community_members (
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  username     TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  PRIMARY KEY (community_id, username)
);
CREATE TABLE IF NOT EXISTS community_groups (
  community_id TEXT NOT NULL REFERENCES communities(id) ON DELETE CASCADE,
  group_id     TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY (community_id, group_id)
);

CREATE TABLE IF NOT EXISTS statuses (
  id         TEXT PRIMARY KEY,
  username   TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  type       TEXT NOT NULL,  -- text | image | video
  text       TEXT NOT NULL DEFAULT '',
  media_url  TEXT NOT NULL DEFAULT '',
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  viewers    TEXT[] NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_statuses_user ON statuses(username, created_at);

CREATE TABLE IF NOT EXISTS app_settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- v3.1: per-user theme preference + optional AI key (never returned by the API)
ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_pref TEXT NOT NULL DEFAULT 'system';
ALTER TABLE users ADD COLUMN IF NOT EXISTS ai_api_key TEXT NOT NULL DEFAULT '';
-- v3: message replies / reactions / edit + call history (safe re-run)
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_to TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_from TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reply_text TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS reactions TEXT NOT NULL DEFAULT '{}';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS edited BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS calls (
  id           TEXT PRIMARY KEY,
  username     TEXT NOT NULL,  -- the user this log row belongs to (caller or callee)
  peer         TEXT NOT NULL,
  kind         TEXT NOT NULL,  -- voice | video
  direction    TEXT NOT NULL,  -- outgoing | incoming
  status       TEXT NOT NULL,  -- completed | missed | declined
  duration_sec INT NOT NULL DEFAULT 0,
  created_at   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calls_user ON calls(username, created_at);
ALTER TABLE messages ADD COLUMN IF NOT EXISTS delivered_to TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS quality TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN IF NOT EXISTS muted BOOLEAN NOT NULL DEFAULT FALSE;
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  username TEXT NOT NULL REFERENCES users(username) ON DELETE CASCADE,
  subscription TEXT NOT NULL,
  created_at BIGINT NOT NULL
);
