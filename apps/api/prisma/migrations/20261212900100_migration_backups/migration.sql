-- Moving mail in from other providers (mail_migrations, migration_settings)
-- and remote backups with restic (backup_config, backup_runs). Stored
-- passwords and keys are AES-256-GCM ciphertext written by the API.

-- CreateTable
CREATE TABLE "mail_migrations" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organization_id" UUID NOT NULL,
    "domain_id" UUID NOT NULL,
    "mailbox_id" UUID NOT NULL,
    "created_by_admin_id" UUID,
    "created_by" TEXT NOT NULL,
    "self_service" BOOLEAN NOT NULL DEFAULT false,
    "provider" TEXT NOT NULL,
    "host" TEXT NOT NULL,
    "port" INTEGER NOT NULL,
    "tls" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "password_enc" TEXT,
    "list_prefix" TEXT NOT NULL DEFAULT '',
    "exclude" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "folder_map" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'ready',
    "cancel_requested" BOOLEAN NOT NULL DEFAULT false,
    "finish_after_run" BOOLEAN NOT NULL DEFAULT false,
    "runs" INTEGER NOT NULL DEFAULT 0,
    "current_run_id" UUID,
    "last_started_at" TIMESTAMPTZ(6),
    "last_finished_at" TIMESTAMPTZ(6),
    "source_messages" INTEGER,
    "copied_messages" INTEGER NOT NULL DEFAULT 0,
    "total_copied" INTEGER NOT NULL DEFAULT 0,
    "last_error" TEXT,
    "last_note" TEXT,
    "credentials_deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mail_migrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "migration_settings" (
    "organization_id" UUID NOT NULL,
    "allow_self_service" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "migration_settings_pkey" PRIMARY KEY ("organization_id")
);

-- CreateTable
CREATE TABLE "backup_config" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "singleton" BOOLEAN NOT NULL DEFAULT true,
    "storage" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "endpoint" TEXT,
    "bucket" TEXT,
    "prefix" TEXT NOT NULL DEFAULT '',
    "region" TEXT,
    "access_key_id" TEXT,
    "secret_access_key_enc" TEXT,
    "secret_access_key_last4" TEXT,
    "sftp_host" TEXT,
    "sftp_port" INTEGER,
    "sftp_user" TEXT,
    "sftp_path" TEXT,
    "sftp_key_enc" TEXT,
    "sftp_public_key" TEXT,
    "sftp_known_hosts" TEXT,
    "repository_password_enc" TEXT NOT NULL,
    "schedule_enabled" BOOLEAN NOT NULL DEFAULT true,
    "schedule_hour" INTEGER NOT NULL DEFAULT 2,
    "schedule_minute" INTEGER NOT NULL DEFAULT 30,
    "keep_daily" INTEGER NOT NULL DEFAULT 7,
    "keep_weekly" INTEGER NOT NULL DEFAULT 4,
    "keep_monthly" INTEGER NOT NULL DEFAULT 6,
    "connected_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backup_config_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backup_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "kind" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "slot" TEXT,
    "requested_by" TEXT NOT NULL,
    "snapshot_id" TEXT,
    "files_new" INTEGER,
    "bytes_added" BIGINT,
    "total_bytes" BIGINT,
    "mailbox_id" UUID,
    "mailbox_address" TEXT,
    "restore_folder" TEXT,
    "error" TEXT,
    "note" TEXT,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "backup_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "mail_migrations_mailbox_id_idx" ON "mail_migrations"("mailbox_id");

-- CreateIndex
CREATE INDEX "mail_migrations_organization_id_idx" ON "mail_migrations"("organization_id");

-- CreateIndex
CREATE INDEX "mail_migrations_status_idx" ON "mail_migrations"("status");

-- CreateIndex
CREATE UNIQUE INDEX "backup_config_singleton_key" ON "backup_config"("singleton");

-- CreateIndex
CREATE UNIQUE INDEX "backup_runs_slot_key" ON "backup_runs"("slot");

-- CreateIndex
CREATE INDEX "backup_runs_created_at_idx" ON "backup_runs"("created_at");

-- CreateIndex
CREATE INDEX "backup_runs_kind_status_idx" ON "backup_runs"("kind", "status");

-- AddForeignKey
ALTER TABLE "mail_migrations" ADD CONSTRAINT "mail_migrations_mailbox_id_fkey" FOREIGN KEY ("mailbox_id") REFERENCES "mailboxes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "migration_settings" ADD CONSTRAINT "migration_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

