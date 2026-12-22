-- AlterTable
ALTER TABLE "incident" ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "explanation" (
    "id" BIGSERIAL NOT NULL,
    "incident_id" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "reason" TEXT,
    "model" TEXT,
    "prompt_version" INTEGER,
    "created_at" TIMESTAMPTZ NOT NULL,
    "reserved_at" TIMESTAMPTZ,
    "finished_at" TIMESTAMPTZ,
    "items" JSONB,
    "input_tokens" INTEGER,
    "output_tokens" INTEGER,

    CONSTRAINT "explanation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "explanation_state_id_idx" ON "explanation"("state", "id");

-- CreateIndex
CREATE INDEX "explanation_reserved_at_idx" ON "explanation"("reserved_at");

-- CreateIndex
CREATE UNIQUE INDEX "explanation_incident_id_revision_key" ON "explanation"("incident_id", "revision");

-- AddForeignKey
ALTER TABLE "explanation" ADD CONSTRAINT "explanation_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
