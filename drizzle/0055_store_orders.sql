CREATE TABLE `store_connections` (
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
	CONSTRAINT "store_connections_provider_check" CHECK("store_connections"."provider" IN ('shopify'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `store_connections_id` ON `store_connections` (`id`);--> statement-breakpoint
CREATE TABLE `store_order_lines` (
	`workspace_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`order_id` text NOT NULL,
	`line_id` text NOT NULL,
	`order_number` text NOT NULL,
	`product_id` text,
	`title` text NOT NULL,
	`quantity` integer NOT NULL,
	`received_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `connection_id`, `order_id`, `line_id`),
	FOREIGN KEY (`workspace_id`,`connection_id`) REFERENCES `store_connections`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `store_order_lines_product` ON `store_order_lines` (`workspace_id`,`connection_id`,`product_id`);--> statement-breakpoint
CREATE TABLE `store_product_links` (
	`workspace_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`product_id` text NOT NULL,
	`printed` integer NOT NULL,
	`model_request_id` text,
	`print_type` text,
	`consumable_id` text,
	`updated_at` integer NOT NULL,
	PRIMARY KEY(`workspace_id`, `connection_id`, `product_id`),
	FOREIGN KEY (`workspace_id`,`connection_id`) REFERENCES `store_connections`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`model_request_id`) REFERENCES `requests`(`workspace_id`,`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`workspace_id`,`consumable_id`) REFERENCES `consumables`(`workspace_id`,`id`) ON UPDATE no action ON DELETE no action,
	CONSTRAINT "store_product_links_print_type_check" CHECK("store_product_links"."print_type" IN ('resin', 'filament') OR "store_product_links"."print_type" IS NULL)
);
