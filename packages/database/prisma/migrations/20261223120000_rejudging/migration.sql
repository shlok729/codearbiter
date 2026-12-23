-- CreateTable
CREATE TABLE "rejudge_batches" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "problem_id" UUID NOT NULL,
    "target_version_id" UUID NOT NULL,
    "requested_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "rejudge_batches_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "judge_runs" ADD COLUMN "rejudge_batch_id" UUID;

-- AddForeignKey
ALTER TABLE "rejudge_batches" ADD CONSTRAINT "rejudge_batches_problem_id_fkey" FOREIGN KEY ("problem_id") REFERENCES "problems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rejudge_batches" ADD CONSTRAINT "rejudge_batches_target_version_id_fkey" FOREIGN KEY ("target_version_id") REFERENCES "problem_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rejudge_batches" ADD CONSTRAINT "rejudge_batches_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judge_runs" ADD CONSTRAINT "judge_runs_rejudge_batch_id_fkey" FOREIGN KEY ("rejudge_batch_id") REFERENCES "rejudge_batches"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Rejudge progress.
CREATE INDEX "judge_runs_rejudge_batch_id_idx" ON "judge_runs"("rejudge_batch_id");

-- Finding every submission to a problem.
CREATE INDEX "submissions_problem_version_id_idx" ON "submissions"("problem_version_id");

-- Pruning expired sessions.
CREATE INDEX "sessions_expires_at_idx" ON "sessions"("expires_at");

-- Pruning old outbox rows. Partial, so Prisma's schema cannot express it.
CREATE INDEX "outbox_events_published_at_idx"
    ON "outbox_events" ("published_at") WHERE "status" = 'PUBLISHED';
