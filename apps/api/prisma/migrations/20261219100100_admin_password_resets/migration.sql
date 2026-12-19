-- One-time password reset links that an owner (or an organisation's
-- administrator) makes for another administrator who forgot their password.
-- Only a SHA-256 of the link's token is kept. Additive only.

CREATE TABLE "admin_password_resets" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "admin_id" UUID NOT NULL,
    -- SHA-256 hex of the token in the link; the token itself is never stored.
    "token_hash" TEXT NOT NULL,
    -- Who made the link; NULL once that administrator is deleted.
    "created_by_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    -- Set when the link is used; a used link never works again.
    "used_at" TIMESTAMPTZ(6),

    CONSTRAINT "admin_password_resets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admin_password_resets_admin_id_fkey" FOREIGN KEY ("admin_id")
      REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "admin_password_resets_created_by_id_fkey" FOREIGN KEY ("created_by_id")
      REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "admin_password_resets_token_hash_key" ON "admin_password_resets"("token_hash");
CREATE INDEX "admin_password_resets_admin_id_idx" ON "admin_password_resets"("admin_id");
CREATE INDEX "admin_password_resets_expires_at_idx" ON "admin_password_resets"("expires_at");
