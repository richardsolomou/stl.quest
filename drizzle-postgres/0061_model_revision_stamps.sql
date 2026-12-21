ALTER TABLE "estimate_jobs" ADD COLUMN "model_revision" integer DEFAULT -1 NOT NULL;--> statement-breakpoint
-- Every statement that writes a request's file name puts a model on it, so the request starts a new model revision,
-- whichever release wrote it. drizzle-kit does not know of triggers or functions.
CREATE FUNCTION "requests_model_revision"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."model_revision" := OLD."model_revision" + 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "requests_model_revision" BEFORE UPDATE OF "file_name" ON "requests" FOR EACH ROW EXECUTE FUNCTION "requests_model_revision"();
