CREATE TABLE "pending_orders" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"message_id" text NOT NULL,
	"vendor" text NOT NULL,
	"currency" text,
	"lines_json" text NOT NULL,
	"received_at" bigint NOT NULL,
	"resolved_at" bigint,
	CONSTRAINT "pending_orders_workspace_id_id_pk" PRIMARY KEY("workspace_id","id")
);
--> statement-breakpoint
ALTER TABLE "pending_orders" ADD CONSTRAINT "pending_orders_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pending_orders_message" ON "pending_orders" USING btree ("workspace_id","message_id");--> statement-breakpoint
CREATE INDEX "pending_orders_received" ON "pending_orders" USING btree ("workspace_id","received_at");