-- Migration number: 0007 	 2026-11-29
-- Attempts at a booking made inside one chat conversation (at most 3).
ALTER TABLE chat_sessions ADD COLUMN book_attempts INTEGER NOT NULL DEFAULT 0;
-- The latest booking details shown back with the hold button (id, details,
-- consent version, state); a new read-back replaces it, so an older button stops working.
ALTER TABLE chat_sessions ADD COLUMN read_back TEXT CHECK (read_back IS NULL OR json_valid(read_back));
-- When the hold button held a time in this conversation; a session holds once.
ALTER TABLE chat_sessions ADD COLUMN held_at INTEGER;
