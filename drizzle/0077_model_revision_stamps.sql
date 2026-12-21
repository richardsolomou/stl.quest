ALTER TABLE `estimate_jobs` ADD `model_revision` integer DEFAULT -1 NOT NULL;--> statement-breakpoint
-- Every statement that writes a request's file name puts a model on it, so the request starts a new model revision,
-- whichever release wrote it. drizzle-kit does not know of triggers: a migration that rebuilds `requests` must create
-- this one again.
CREATE TRIGGER `requests_model_revision` AFTER UPDATE OF `file_name` ON `requests`
BEGIN
  UPDATE `requests` SET `model_revision` = OLD.`model_revision` + 1 WHERE `workspace_id` = OLD.`workspace_id` AND `id` = OLD.`id`;
END;
