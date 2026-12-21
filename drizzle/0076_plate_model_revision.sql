ALTER TABLE `plate_items` ADD `model_revision` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `requests` ADD `model_revision` integer DEFAULT 0 NOT NULL;