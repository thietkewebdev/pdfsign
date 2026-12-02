-- Which party a signer signs for: "Bên A", "Bên B", "Bên giao"… (free text, shown on
-- the boxes, signing page, audit trail and verification page).
ALTER TABLE envelope_signers ADD COLUMN IF NOT EXISTS party TEXT;
