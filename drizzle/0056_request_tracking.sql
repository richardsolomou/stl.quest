ALTER TABLE `requests` ADD `contact_name` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `contact_email` text;--> statement-breakpoint
ALTER TABLE `requests` ADD `tracking_token` text;--> statement-breakpoint
CREATE UNIQUE INDEX `requests_tracking_token_unique` ON `requests` (`tracking_token`);