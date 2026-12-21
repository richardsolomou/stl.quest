ALTER TABLE "estimate_jobs" ADD COLUMN "model_revision" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE "plate_items" ADD COLUMN "model_revision_verified" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- A request takes a new model only by completing an attach or a model copy, and only while that operation is still
-- uncommitted. Each write of the file name in one sets the revision one past the stored one; any other write of the file
-- name keeps the stored revision, whatever revision it set itself. That covers every release: an earlier one writes the
-- file name to itself to lock the row, and raises the revision by hand in an attach, which a second completion of the same
-- upload would repeat once the first has committed. Under READ COMMITTED a write that waited on the row lock runs this
-- query after the first completion commits, so it reads that operation committed. drizzle-kit does not know of triggers
-- or functions.
-- This is a BEFORE trigger, so `RETURNING model_revision` reads the trigger's value; SQLite's is an AFTER trigger, whose
-- value it does not return. Read the revision with a later query.
CREATE FUNCTION "requests_model_revision"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."model_revision" := OLD."model_revision";
  IF EXISTS (
    SELECT 1 FROM "operations"
    WHERE "workspace_id" = OLD."workspace_id" AND "request_id" = OLD."id" AND "kind" IN ('attach', 'copyModel')
      AND "state" <> 'committed'
  ) THEN
    NEW."model_revision" := OLD."model_revision" + 1;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "requests_model_revision" BEFORE UPDATE OF "file_name" ON "requests" FOR EACH ROW EXECUTE FUNCTION "requests_model_revision"();
