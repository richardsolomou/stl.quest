ALTER TABLE `estimate_jobs` ADD `model_revision` integer DEFAULT -1 NOT NULL;--> statement-breakpoint
ALTER TABLE `plate_items` ADD `model_revision_verified` integer DEFAULT false NOT NULL;--> statement-breakpoint
-- A request takes a new model only by completing an attach or a model copy, and only while that operation is still
-- uncommitted. Each write of the file name in one sets the revision one past the stored one; any other write of the file
-- name keeps the stored revision, whatever revision it set itself. That covers every release: an earlier one writes the
-- file name to itself to lock the row, and raises the revision by hand in an attach, which a second completion of the same
-- upload would repeat once the first has committed. drizzle-kit does not know of triggers: a migration that rebuilds
-- `requests` must create this one again.
-- This is an AFTER trigger, so `RETURNING model_revision` reads the statement's own value, not the trigger's; Postgres's
-- is a BEFORE trigger, whose value it returns. Read the revision with a later query.
CREATE TRIGGER `requests_model_revision` AFTER UPDATE OF `file_name` ON `requests`
BEGIN
  UPDATE `requests`
  SET `model_revision` = OLD.`model_revision` + EXISTS (
    SELECT 1 FROM `operations`
    WHERE `workspace_id` = OLD.`workspace_id` AND `request_id` = OLD.`id` AND `kind` IN ('attach', 'copyModel')
      AND `state` <> 'committed'
  )
  WHERE `workspace_id` = OLD.`workspace_id` AND `id` = OLD.`id`;
END;
