-- SHA-256 of each stored version, so the public verification page compares hashes
-- without reading files from disk (filled lazily for older versions).
ALTER TABLE document_versions ADD COLUMN IF NOT EXISTS sha256 TEXT;
