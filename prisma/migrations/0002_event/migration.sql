-- CreateTable
CREATE TABLE "event" (
    "pk" BIGSERIAL NOT NULL,
    "source_id" TEXT NOT NULL,
    "external_id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "env" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "at" TIMESTAMPTZ NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL,
    "payload_json" JSONB NOT NULL,
    "digest" TEXT NOT NULL,
    "slot_key" TEXT,

    CONSTRAINT "event_pkey" PRIMARY KEY ("pk")
);

-- CreateIndex
CREATE UNIQUE INDEX "event_slot_key_key" ON "event"("slot_key");

-- CreateIndex
CREATE INDEX "event_env_service_kind_at_idx" ON "event"("env", "service", "kind", "at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "event_source_id_external_id_key" ON "event"("source_id", "external_id");

-- AddForeignKey
ALTER TABLE "event" ADD CONSTRAINT "event_source_id_fkey" FOREIGN KEY ("source_id") REFERENCES "source"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

