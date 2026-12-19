PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_store_connections` (
	`workspace_id` text NOT NULL,
	`id` text NOT NULL,
	`provider` text NOT NULL,
	`shop` text NOT NULL,
	`credentials_json` text NOT NULL,
	`webhook_id` text,
	`created_at` integer NOT NULL,
	`received_at` integer,
	PRIMARY KEY(`workspace_id`, `id`),
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "store_connections_provider_check" CHECK("__new_store_connections"."provider" IN ('shopify', 'woocommerce'))
);
--> statement-breakpoint
INSERT INTO `__new_store_connections`("workspace_id", "id", "provider", "shop", "credentials_json", "webhook_id", "created_at", "received_at") SELECT "workspace_id", "id", "provider", "shop", "credentials_json", "webhook_id", "created_at", "received_at" FROM `store_connections`;--> statement-breakpoint
DROP TABLE `store_connections`;--> statement-breakpoint
ALTER TABLE `__new_store_connections` RENAME TO `store_connections`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `store_connections_id` ON `store_connections` (`id`);