-- Prisma cannot express a partial index, so this one exists only here.
-- Backups are few and are read for every service, every minute.
CREATE INDEX "event_backup_idx" ON "event"("env", "service", "at") WHERE "kind" = 'backup';
