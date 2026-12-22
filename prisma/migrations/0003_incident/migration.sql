-- CreateTable
CREATE TABLE "scan" (
    "env" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "watermark" TIMESTAMPTZ NOT NULL,
    "evaluated_at" TIMESTAMPTZ,
    "previous_at" TIMESTAMPTZ,

    CONSTRAINT "scan_pkey" PRIMARY KEY ("env","service")
);

-- CreateTable
CREATE TABLE "incident" (
    "id" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "env" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL,
    "seen_at" TIMESTAMPTZ NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "closed_at" TIMESTAMPTZ,
    "close_reason" TEXT,

    CONSTRAINT "incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "finding" (
    "id" BIGSERIAL NOT NULL,
    "incident_id" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "window_end" TIMESTAMPTZ NOT NULL,
    "rule_version" INTEGER NOT NULL,
    "verdict" TEXT NOT NULL,
    "severity" TEXT NOT NULL,
    "facts_json" JSONB NOT NULL,
    "check_id" TEXT NOT NULL,
    "superseded_at" TIMESTAMPTZ,

    CONSTRAINT "finding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "evidence" (
    "id" BIGSERIAL NOT NULL,
    "finding_id" BIGINT NOT NULL,
    "event_pk" BIGINT,
    "snapshot_json" JSONB NOT NULL,

    CONSTRAINT "evidence_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit" (
    "id" BIGSERIAL NOT NULL,
    "actor" TEXT NOT NULL,
    "incident_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "at" TIMESTAMPTZ NOT NULL,
    "detail" JSONB NOT NULL,

    CONSTRAINT "audit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "finding_incident_id_window_end_idx" ON "finding"("incident_id", "window_end");

-- CreateIndex
CREATE INDEX "evidence_finding_id_idx" ON "evidence"("finding_id");

-- CreateIndex
CREATE INDEX "evidence_event_pk_idx" ON "evidence"("event_pk");

-- CreateIndex
CREATE INDEX "audit_incident_id_idx" ON "audit"("incident_id");

-- AddForeignKey
ALTER TABLE "finding" ADD CONSTRAINT "finding_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_finding_id_fkey" FOREIGN KEY ("finding_id") REFERENCES "finding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "evidence" ADD CONSTRAINT "evidence_event_pk_fkey" FOREIGN KEY ("event_pk") REFERENCES "event"("pk") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit" ADD CONSTRAINT "audit_incident_id_fkey" FOREIGN KEY ("incident_id") REFERENCES "incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Prisma cannot express partial indexes, so these two exist only here.
-- One active incident for each service and environment.
CREATE UNIQUE INDEX "incident_active_key" ON "incident"("env", "service") WHERE "state" <> 'closed';

-- One current result for each rule, resource and window. Superseded rows stay as history.
CREATE UNIQUE INDEX "finding_current_key" ON "finding"("incident_id", "rule", "resource", "window_end", "rule_version") WHERE "superseded_at" IS NULL;
