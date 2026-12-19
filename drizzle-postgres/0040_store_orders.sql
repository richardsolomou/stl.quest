CREATE TABLE "store_connections" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"provider" text NOT NULL,
	"shop" text NOT NULL,
	"credentials_json" text NOT NULL,
	"webhook_id" text,
	"created_at" bigint NOT NULL,
	"received_at" bigint,
	CONSTRAINT "store_connections_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "store_connections_provider_check" CHECK ("store_connections"."provider" IN ('shopify'))
);
--> statement-breakpoint
CREATE TABLE "store_order_lines" (
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"order_id" text NOT NULL,
	"line_id" text NOT NULL,
	"order_number" text NOT NULL,
	"product_id" text,
	"title" text NOT NULL,
	"quantity" integer NOT NULL,
	"received_at" bigint NOT NULL,
	CONSTRAINT "store_order_lines_workspace_id_connection_id_order_id_line_id_pk" PRIMARY KEY("workspace_id","connection_id","order_id","line_id")
);
--> statement-breakpoint
CREATE TABLE "store_product_links" (
	"workspace_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"product_id" text NOT NULL,
	"printed" integer NOT NULL,
	"model_request_id" text,
	"print_type" text,
	"consumable_id" text,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "store_product_links_workspace_id_connection_id_product_id_pk" PRIMARY KEY("workspace_id","connection_id","product_id"),
	CONSTRAINT "store_product_links_print_type_check" CHECK ("store_product_links"."print_type" IN ('resin', 'filament') OR "store_product_links"."print_type" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "store_connections" ADD CONSTRAINT "store_connections_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_order_lines" ADD CONSTRAINT "store_order_lines_workspace_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."store_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_product_links" ADD CONSTRAINT "store_product_links_workspace_connection_fk" FOREIGN KEY ("workspace_id","connection_id") REFERENCES "public"."store_connections"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_product_links" ADD CONSTRAINT "store_product_links_workspace_request_fk" FOREIGN KEY ("workspace_id","model_request_id") REFERENCES "public"."requests"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "store_product_links" ADD CONSTRAINT "store_product_links_workspace_consumable_fk" FOREIGN KEY ("workspace_id","consumable_id") REFERENCES "public"."consumables"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "store_connections_id" ON "store_connections" USING btree ("id");--> statement-breakpoint
CREATE INDEX "store_order_lines_product" ON "store_order_lines" USING btree ("workspace_id","connection_id","product_id");