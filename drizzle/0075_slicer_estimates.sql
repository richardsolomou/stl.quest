CREATE TABLE `estimate_jobs` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`request_id` text NOT NULL,
	`preset_id` text NOT NULL,
	`preset_digest` text NOT NULL,
	`model_path` text NOT NULL,
	`status` text NOT NULL,
	`attempts` integer NOT NULL,
	`claimed_at` integer NOT NULL,
	`lease_expires_at` integer NOT NULL,
	`seconds` real,
	`grams` real,
	`engine_version` text,
	`failure_code` text,
	`failure_detail` text,
	`completed_at` integer,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`request_id`) REFERENCES `requests`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`preset_id`) REFERENCES `quoting_presets`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "estimate_jobs_status_check" CHECK("estimate_jobs"."status" IN ('claimed', 'done', 'failed')),
	CONSTRAINT "estimate_jobs_failure_code_check" CHECK("estimate_jobs"."failure_code" IN ('unsupported_model', 'invalid_preset', 'timeout', 'out_of_memory', 'engine_error', 'abandoned') OR "estimate_jobs"."failure_code" IS NULL)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `estimate_jobs_workspace_request_unique` ON `estimate_jobs` (`workspace_id`,`request_id`);--> statement-breakpoint
CREATE INDEX `estimate_jobs_workspace_preset` ON `estimate_jobs` (`workspace_id`,`preset_id`);--> statement-breakpoint
CREATE TABLE `quoting_presets` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`position` integer NOT NULL,
	`name` text NOT NULL,
	`printer_id` text,
	`engine` text NOT NULL,
	`machine_profile` text NOT NULL,
	`process_profile` text NOT NULL,
	`filament_profile` text NOT NULL,
	`digest` text NOT NULL,
	`archived_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`printer_id`) REFERENCES `printers`(`workspace_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "quoting_presets_engine_check" CHECK("quoting_presets"."engine" IN ('orcaslicer'))
);
--> statement-breakpoint
CREATE INDEX `quoting_presets_position` ON `quoting_presets` (`workspace_id`,`position`);