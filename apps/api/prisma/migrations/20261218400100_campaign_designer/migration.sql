-- campaigns: the email designer. Additive only.

-- The designer's document for messages made in it. html stays what is sent;
-- the API renders it from the design on every save.
ALTER TABLE "campaigns" ADD COLUMN "design" JSONB;
ALTER TABLE "campaign_templates" ADD COLUMN "design" JSONB;

-- Pictures for campaign messages, served without sign-in at an unguessable
-- address so recipients' mail apps can load them.
CREATE TABLE "campaign_images" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "content_type" TEXT NOT NULL,
    "bytes" BYTEA NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "sha256" TEXT NOT NULL,
    "file_name" TEXT NOT NULL DEFAULT '',
    "created_by" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_images_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "campaign_images_content_type_check" CHECK ("content_type" IN ('image/png', 'image/jpeg', 'image/gif', 'image/webp'))
);

CREATE UNIQUE INDEX "campaign_images_token_key" ON "campaign_images"("token");
CREATE INDEX "campaign_images_organization_id_created_at_idx" ON "campaign_images"("organization_id", "created_at");
CREATE INDEX "campaign_images_organization_id_sha256_idx" ON "campaign_images"("organization_id", "sha256");
