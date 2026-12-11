CREATE TABLE `pending_orders` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`message_id` text NOT NULL,
	`vendor` text NOT NULL,
	`currency` text,
	`lines_json` text NOT NULL,
	`received_at` integer NOT NULL,
	`resolved_at` integer,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `pending_orders_message` ON `pending_orders` (`workspace_id`,`message_id`);--> statement-breakpoint
CREATE INDEX `pending_orders_received` ON `pending_orders` (`workspace_id`,`received_at`);