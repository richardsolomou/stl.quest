CREATE TABLE `copy_stage_changes` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`request_id` text NOT NULL,
	`from_status` text,
	`to_status` text,
	`copies` integer NOT NULL,
	`changed_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "copy_stage_changes_copies_check" CHECK("copy_stage_changes"."copies" > 0),
	CONSTRAINT "copy_stage_changes_stage_check" CHECK("copy_stage_changes"."from_status" IS NOT NULL OR "copy_stage_changes"."to_status" IS NOT NULL)
);
--> statement-breakpoint
CREATE INDEX `copy_stage_changes_changed` ON `copy_stage_changes` (`workspace_id`,`changed_at`);--> statement-breakpoint
CREATE INDEX `copy_stage_changes_request` ON `copy_stage_changes` (`workspace_id`,`request_id`);