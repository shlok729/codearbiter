-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "language" AS ENUM ('CPP20', 'JAVA', 'PYTHON');

-- CreateEnum
CREATE TYPE "version_state" AS ENUM ('DRAFT', 'PUBLISHED');

-- CreateEnum
CREATE TYPE "run_status" AS ENUM ('QUEUED', 'COMPILING', 'JUDGING', 'COMPLETED');

-- CreateEnum
CREATE TYPE "verdict" AS ENUM ('AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'IE');

-- CreateEnum
CREATE TYPE "test_outcome" AS ENUM ('AC', 'WA', 'TLE', 'MLE', 'RE', 'SKIPPED');

-- CreateEnum
CREATE TYPE "outbox_status" AS ENUM ('PENDING', 'PUBLISHING', 'PUBLISHED');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "username" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "role" "user_role" NOT NULL DEFAULT 'USER',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "problems" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "slug" TEXT NOT NULL,
    "published_version_id" UUID,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "problems_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "problem_versions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "problem_id" UUID NOT NULL,
    "version_number" INTEGER NOT NULL,
    "state" "version_state" NOT NULL DEFAULT 'DRAFT',
    "title" TEXT NOT NULL,
    "statement_md" TEXT NOT NULL,
    "time_limit_ms" INTEGER NOT NULL,
    "memory_limit_mb" INTEGER NOT NULL,
    "language_overrides" JSONB,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "problem_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "test_cases" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "problem_version_id" UUID NOT NULL,
    "ordinal" INTEGER NOT NULL,
    "is_sample" BOOLEAN NOT NULL,
    "input" BYTEA NOT NULL,
    "expected_output" BYTEA NOT NULL,

    CONSTRAINT "test_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "submissions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "problem_version_id" UUID NOT NULL,
    "language" "language" NOT NULL,
    "source_code" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "current_judge_run_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "submissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "judge_runs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "submission_id" UUID NOT NULL,
    "run_number" INTEGER NOT NULL,
    "problem_version_id" UUID NOT NULL,
    "status" "run_status" NOT NULL DEFAULT 'QUEUED',
    "verdict" "verdict",
    "verdict_reason" TEXT,
    "attempt" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 3,
    "locked_by" TEXT,
    "processing_lease_until" TIMESTAMPTZ(3),
    "lease_token" BIGINT NOT NULL DEFAULT 0,
    "effective_time_limit_ms" INTEGER,
    "effective_memory_limit_mb" INTEGER,
    "max_time_ms" INTEGER,
    "max_memory_kb" INTEGER,
    "compile_output" TEXT,
    "sandbox_runtime" TEXT,
    "sandbox_image" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(3),
    "completed_at" TIMESTAMPTZ(3),

    CONSTRAINT "judge_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "submission_test_results" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "judge_run_id" UUID NOT NULL,
    "test_case_id" UUID NOT NULL,
    "outcome" "test_outcome" NOT NULL,
    "time_ms" INTEGER,
    "memory_kb" INTEGER,
    "stdout_excerpt" BYTEA,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "submission_test_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "judge_run_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "priority" INTEGER NOT NULL,
    "status" "outbox_status" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_at" TIMESTAMPTZ(3),

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "problems_slug_key" ON "problems"("slug");

-- CreateIndex
CREATE UNIQUE INDEX "problems_published_version_id_key" ON "problems"("published_version_id");

-- CreateIndex
CREATE INDEX "problems_created_at_id_idx" ON "problems"("created_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "problem_versions_problem_id_version_number_key" ON "problem_versions"("problem_id", "version_number");

-- CreateIndex
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_problem_version_id_ordinal_key"
    UNIQUE ("problem_version_id", "ordinal") DEFERRABLE INITIALLY IMMEDIATE;

-- CreateIndex
CREATE UNIQUE INDEX "submissions_current_judge_run_id_key" ON "submissions"("current_judge_run_id");

-- CreateIndex
CREATE INDEX "submissions_user_id_created_at_id_idx" ON "submissions"("user_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "submissions_user_id_idempotency_key_key" ON "submissions"("user_id", "idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "judge_runs_submission_id_run_number_key" ON "judge_runs"("submission_id", "run_number");

-- CreateIndex
CREATE UNIQUE INDEX "submission_test_results_judge_run_id_test_case_id_key" ON "submission_test_results"("judge_run_id", "test_case_id");

-- CreateIndex
CREATE INDEX "outbox_events_judge_run_id_idx" ON "outbox_events"("judge_run_id");

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problems" ADD CONSTRAINT "problems_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problems" ADD CONSTRAINT "problems_published_version_id_fkey" FOREIGN KEY ("published_version_id") REFERENCES "problem_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problem_versions" ADD CONSTRAINT "problem_versions_problem_id_fkey" FOREIGN KEY ("problem_id") REFERENCES "problems"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "problem_versions" ADD CONSTRAINT "problem_versions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_problem_version_id_fkey" FOREIGN KEY ("problem_version_id") REFERENCES "problem_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_problem_version_id_fkey" FOREIGN KEY ("problem_version_id") REFERENCES "problem_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_current_judge_run_id_fkey" FOREIGN KEY ("current_judge_run_id") REFERENCES "judge_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judge_runs" ADD CONSTRAINT "judge_runs_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "submissions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "judge_runs" ADD CONSTRAINT "judge_runs_problem_version_id_fkey" FOREIGN KEY ("problem_version_id") REFERENCES "problem_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "submission_test_results" ADD CONSTRAINT "submission_test_results_judge_run_id_fkey" FOREIGN KEY ("judge_run_id") REFERENCES "judge_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "submission_test_results" ADD CONSTRAINT "submission_test_results_test_case_id_fkey" FOREIGN KEY ("test_case_id") REFERENCES "test_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_judge_run_id_fkey" FOREIGN KEY ("judge_run_id") REFERENCES "judge_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ---------------------------------------------------------------------------
-- Hand-written from here: constraints that Prisma's schema cannot express.
-- ---------------------------------------------------------------------------

-- Partial indexes
CREATE UNIQUE INDEX "problem_versions_one_draft_key"
    ON "problem_versions" ("problem_id") WHERE "state" = 'DRAFT';
CREATE INDEX "judge_runs_active_lease_idx"
    ON "judge_runs" ("processing_lease_until") WHERE "status" IN ('COMPILING', 'JUDGING');
CREATE INDEX "judge_runs_queued_idx"
    ON "judge_runs" ("created_at") WHERE "status" = 'QUEUED';
CREATE INDEX "outbox_events_unpublished_idx"
    ON "outbox_events" ("priority", "next_attempt_at") WHERE "status" <> 'PUBLISHED';

-- Case-insensitive uniqueness. Emails are stored in lower case.
CREATE UNIQUE INDEX "users_username_lower_key" ON "users" (lower("username"));
ALTER TABLE "users" ADD CONSTRAINT "users_email_lower_check" CHECK ("email" = lower("email"));

ALTER TABLE "problem_versions"
    ADD CONSTRAINT "problem_versions_published_at_check"
        CHECK (("state" = 'PUBLISHED') = ("published_at" IS NOT NULL)),
    ADD CONSTRAINT "problem_versions_limits_check"
        CHECK ("version_number" >= 1 AND "time_limit_ms" > 0 AND "memory_limit_mb" > 0);

ALTER TABLE "test_cases" ADD CONSTRAINT "test_cases_ordinal_check" CHECK ("ordinal" >= 1);

ALTER TABLE "judge_runs"
    ADD CONSTRAINT "judge_runs_verdict_when_completed_check"
        CHECK (("status" = 'COMPLETED') = ("verdict" IS NOT NULL)),
    ADD CONSTRAINT "judge_runs_counters_check"
        CHECK ("run_number" >= 1 AND "lease_token" >= 0
               AND "attempt" >= 0 AND "attempt" <= "max_attempts");

-- ---------------------------------------------------------------------------
-- Published versions and their tests are immutable.
-- SQLSTATE CA001 lets the API report VERSION_IMMUTABLE.
-- ---------------------------------------------------------------------------

CREATE FUNCTION "freeze_problem_version"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."state" = 'PUBLISHED' THEN
            RAISE EXCEPTION 'a version must be created as a draft' USING ERRCODE = 'CA001';
        END IF;
        RETURN NEW;
    END IF;
    IF TG_OP = 'TRUNCATE' OR OLD."state" = 'PUBLISHED' THEN
        RAISE EXCEPTION 'published problem versions are immutable' USING ERRCODE = 'CA001';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER "problem_versions_freeze"
    BEFORE INSERT OR UPDATE OR DELETE ON "problem_versions"
    FOR EACH ROW EXECUTE FUNCTION "freeze_problem_version"();
CREATE TRIGGER "problem_versions_freeze_truncate"
    BEFORE TRUNCATE ON "problem_versions"
    FOR EACH STATEMENT EXECUTE FUNCTION "freeze_problem_version"();

-- FOR SHARE waits for a concurrent publish and then sees its result. The row
-- lock taken by the foreign key alone would not conflict with publishing.
CREATE FUNCTION "assert_version_is_draft"(version_id uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    version_state_now "version_state";
BEGIN
    SELECT "state" INTO version_state_now FROM "problem_versions" WHERE "id" = version_id FOR SHARE;
    IF version_state_now = 'PUBLISHED' THEN
        RAISE EXCEPTION 'test cases of a published version are immutable' USING ERRCODE = 'CA001';
    END IF;
END
$$;

CREATE FUNCTION "freeze_test_case"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'TRUNCATE' THEN
        RAISE EXCEPTION 'test cases cannot be truncated' USING ERRCODE = 'CA001';
    END IF;
    IF TG_OP <> 'INSERT' THEN
        PERFORM "assert_version_is_draft"(OLD."problem_version_id");
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM "assert_version_is_draft"(NEW."problem_version_id");
        RETURN NEW;
    END IF;
    RETURN OLD;
END
$$;

CREATE TRIGGER "test_cases_freeze"
    BEFORE INSERT OR UPDATE OR DELETE ON "test_cases"
    FOR EACH ROW EXECUTE FUNCTION "freeze_test_case"();
CREATE TRIGGER "test_cases_freeze_truncate"
    BEFORE TRUNCATE ON "test_cases"
    FOR EACH STATEMENT EXECUTE FUNCTION "freeze_test_case"();

-- A problem can only point to one of its own published versions.
CREATE FUNCTION "check_published_version"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."published_version_id" IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM "problem_versions"
        WHERE "id" = NEW."published_version_id"
          AND "problem_id" = NEW."id"
          AND "state" = 'PUBLISHED'
    ) THEN
        RAISE EXCEPTION 'not a published version of this problem' USING ERRCODE = 'CA002';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER "problems_published_version_check"
    BEFORE INSERT OR UPDATE OF "published_version_id", "id" ON "problems"
    FOR EACH ROW EXECUTE FUNCTION "check_published_version"();
