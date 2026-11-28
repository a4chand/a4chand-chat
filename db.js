/**
 * db.js — Postgres connection + schema init + admin seed (A4CHAND).
 * DATABASE_URL: Neon (production, SSL) or local Postgres.
 * Default local: postgres://a4chand:a4chand-local@localhost:5432/a4chand
 */
'use strict';
const { Pool } = require('pg');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

const DATABASE_URL = process.env.DATABASE_URL || 'postgres://a4chand:a4chand-local@localhost:5432/a4chand';
const isLocal = /localhost|127\.0\.0\.1/.test(DATABASE_URL);

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 10,
});

const ADMIN_USERNAME = 'a4chand';
const ADMIN_TEMP_PASSWORD = process.env.ADMIN_TEMP_PASSWORD || 'a4chand-admin';
const DEFAULT_AUTO_REPLY = 'Salam! 👋 Thanks for messaging A4CHAND. The admin will reply to you soon. — A4CHAND (Official Admin)';
const DEFAULT_WELCOME = 'Welcome to A4CHAND! 🎉 Your account has been approved. You can now chat, call and share with anyone — just search their username and add them as a contact. — A4CHAND (Official Admin)';

async function init() {
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schema);

  // Seed the admin account (pre-approved, verified, own logo as DP).
  const hash = bcrypt.hashSync(ADMIN_TEMP_PASSWORD, 10);
  await pool.query(
    `INSERT INTO users (username, display_name, password_hash, bio, avatar_url, role, verified, approved, banned, created_at, last_seen)
     VALUES ($1, $2, $3, $4, $5, 'admin', TRUE, TRUE, FALSE, $6, $6)
     ON CONFLICT (username) DO NOTHING`,
    [ADMIN_USERNAME, 'A4CHAND', hash, 'Official admin of A4CHAND', '/logo.svg', Date.now()]
  );
  // Seed the built-in A4CHAND AI assistant (a bot contact, not a login account).
  // Users message it like any contact; the server answers with the built-in
  // assistant — no external API key needed for the basic version.
  const aiHash = bcrypt.hashSync(crypto.randomUUID(), 10);
  await pool.query(
    `INSERT INTO users (username, display_name, password_hash, bio, avatar_url, role, verified, approved, banned, created_at, last_seen)
     VALUES ($1, $2, $3, $4, $5, 'bot', TRUE, TRUE, FALSE, $6, $6)
     ON CONFLICT (username) DO NOTHING`,
    ['a4chand-ai', 'A4CHAND AI', aiHash, '✨ Built-in AI assistant — ask me anything, I draft replies and help you write messages.', '/logo.svg', Date.now()]
  );
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('autoReply', $1)
     ON CONFLICT (key) DO NOTHING`,
    [DEFAULT_AUTO_REPLY]
  );
  await pool.query(
    `INSERT INTO app_settings (key, value) VALUES ('welcomeMessage', $1)
     ON CONFLICT (key) DO NOTHING`,
    [DEFAULT_WELCOME]
  );
  const admin = await pool.query('SELECT username, approved FROM users WHERE username=$1', [ADMIN_USERNAME]);
  console.log('[db] Postgres ready. Admin A4CHAND seeded, approved =', admin.rows[0] && admin.rows[0].approved);
}

module.exports = { pool, init, ADMIN_USERNAME, ADMIN_TEMP_PASSWORD };
