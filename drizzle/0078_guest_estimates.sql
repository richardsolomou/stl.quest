CREATE UNIQUE INDEX `guest_uploads_workspace_id_unique` ON `guest_uploads` (`workspace_id`,`id`);--> statement-breakpoint
CREATE TABLE `guest_estimates` (
	`workspace_id` text NOT NULL,
	`upload_id` text NOT NULL,
	`preset_id` text NOT NULL,
	`preset_digest` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`requested_at` integer NOT NULL,
	`claim_id` text,
	`claimed_at` integer,
	`lease_expires_at` integer,
	`seconds` real,
	`grams` real,
	`engine_version` text,
	`failure_code` text,
	`failure_detail` text,
	`completed_at` integer,
	PRIMARY KEY(`workspace_id`, `upload_id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`upload_id`) REFERENCES `guest_uploads`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`preset_id`) REFERENCES `quoting_presets`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "guest_estimates_status_check" CHECK("guest_estimates"."status" IN ('waiting', 'claimed', 'done', 'failed')),
	CONSTRAINT "guest_estimates_failure_code_check" CHECK("guest_estimates"."failure_code" IN ('unsupported_model', 'invalid_preset', 'timeout', 'out_of_memory', 'engine_error', 'abandoned') OR "guest_estimates"."failure_code" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `guest_estimates_workspace_claim_unique` ON `guest_estimates` (`workspace_id`,`claim_id`);--> statement-breakpoint
CREATE INDEX `guest_estimates_workspace_status` ON `guest_estimates` (`workspace_id`,`status`,`requested_at`);
