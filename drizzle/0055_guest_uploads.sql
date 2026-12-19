CREATE TABLE `guest_uploads` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`file_name` text NOT NULL,
	`client` text NOT NULL,
	`bytes` integer NOT NULL,
	`measured_at` integer,
	`width_mm` real,
	`depth_mm` real,
	`height_mm` real,
	`volume_mm3` real,
	`surface_area_mm2` real,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `guest_uploads_workspace_expiry` ON `guest_uploads` (`workspace_id`,`expires_at`);--> statement-breakpoint
CREATE INDEX `guest_uploads_workspace_client` ON `guest_uploads` (`workspace_id`,`client`,`expires_at`);