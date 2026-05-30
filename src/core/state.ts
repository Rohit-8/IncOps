import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { workspaceRoot } from './env.js';

const dbPath = join(workspaceRoot(), '.incops', 'state.db');
mkdirSync(dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS incidents (
    id              TEXT PRIMARY KEY,
    created_at      TEXT NOT NULL,
    env             TEXT NOT NULL,
    raw_input       TEXT NOT NULL,
    normalized      TEXT NOT NULL,
    splunk_strategy TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS incident_notes (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id  TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    note         TEXT NOT NULL,
    FOREIGN KEY (incident_id) REFERENCES incidents(id)
  );

  CREATE INDEX IF NOT EXISTS idx_notes_incident ON incident_notes(incident_id);
`);
