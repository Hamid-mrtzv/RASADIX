-- AlterTable
ALTER TABLE "notification" ADD COLUMN     "silence_id" BIGINT,
ALTER COLUMN "incident_id" DROP NOT NULL,
ALTER COLUMN "revision" DROP NOT NULL;

-- CreateTable
CREATE TABLE "silence" (
    "id" BIGSERIAL NOT NULL,
    "source_id" TEXT NOT NULL,
    "started_at" TIMESTAMPTZ NOT NULL,
    "ended_at" TIMESTAMPTZ,

    CONSTRAINT "silence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_silence_id_key" ON "notification"("silence_id");

-- AddForeignKey
ALTER TABLE "silence" ADD CONSTRAINT "silence_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "source"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification" ADD CONSTRAINT "notification_silence_id_fkey" FOREIGN KEY ("silence_id") REFERENCES "silence"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Prisma cannot express a partial index, so this one exists only here.
-- One open silence for each source, so it is announced once.
CREATE UNIQUE INDEX "silence_open_key" ON "silence"("source_id") WHERE "ended_at" IS NULL;
