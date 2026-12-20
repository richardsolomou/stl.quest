PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_operations` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`request_id` text,
	`upload_id` text,
	`payload_json` text NOT NULL,
	`state` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "operations_kind_check" CHECK("__new_operations"."kind" IN ('move', 'delete', 'upload', 'attach', 'repeat', 'copyModel')),
	CONSTRAINT "operations_state_check" CHECK("__new_operations"."state" IN ('prepared', 'assets_moved', 'committed'))
);
--> statement-breakpoint
INSERT INTO `__new_operations`("id", "workspace_id", "kind", "request_id", "upload_id", "payload_json", "state", "created_at", "updated_at") SELECT "id", "workspace_id", "kind", "request_id", "upload_id", "payload_json", "state", "created_at", "updated_at" FROM `operations`;--> statement-breakpoint
DROP TABLE `operations`;--> statement-breakpoint
ALTER TABLE `__new_operations` RENAME TO `operations`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `operations_state` ON `operations` (`state`,`created_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `operations_active_request` ON `operations` (`workspace_id`,`request_id`) WHERE "operations"."request_id" IS NOT NULL AND "operations"."state" <> 'committed';--> statement-breakpoint
CREATE UNIQUE INDEX `operations_upload` ON `operations` (`workspace_id`,`upload_id`) WHERE "operations"."upload_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `__new_store_order_lines` (
	`workspace_id` text NOT NULL,
	`connection_id` text NOT NULL,
	`order_id` text NOT NULL,
	`line_id` text NOT NULL,
	`order_number` text NOT NULL,
	`product_id` text,
	`title` text NOT NULL,
	`quantity` integer NOT NULL,
	`received_at` integer NOT NULL,
	`request_id` text,
	PRIMARY KEY(`workspace_id`, `connection_id`, `order_id`, `line_id`),
	FOREIGN KEY (`workspace_id`,`connection_id`) REFERENCES `store_connections`(`workspace_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`,`request_id`) REFERENCES `requests`(`workspace_id`,`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_store_order_lines`("workspace_id", "connection_id", "order_id", "line_id", "order_number", "product_id", "title", "quantity", "received_at", "request_id") SELECT "workspace_id", "connection_id", "order_id", "line_id", "order_number", "product_id", "title", "quantity", "received_at", NULL FROM `store_order_lines`;--> statement-breakpoint
DROP TABLE `store_order_lines`;--> statement-breakpoint
ALTER TABLE `__new_store_order_lines` RENAME TO `store_order_lines`;--> statement-breakpoint
CREATE INDEX `store_order_lines_product` ON `store_order_lines` (`workspace_id`,`connection_id`,`product_id`);--> statement-breakpoint
CREATE INDEX `store_order_lines_request` ON `store_order_lines` (`workspace_id`,`request_id`);