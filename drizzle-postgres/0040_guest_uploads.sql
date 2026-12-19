CREATE TABLE "guest_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL,
	"file_name" text NOT NULL,
	"client" text NOT NULL,
	"bytes" bigint NOT NULL,
	"measured_at" bigint,
	"width_mm" real,
	"depth_mm" real,
	"height_mm" real,
	"volume_mm3" real,
	"surface_area_mm2" real,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL
);
--> statement-breakpoint
ALTER TABLE "guest_uploads" ADD CONSTRAINT "guest_uploads_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "guest_uploads_workspace_expiry" ON "guest_uploads" USING btree ("workspace_id","expires_at");--> statement-breakpoint
CREATE INDEX "guest_uploads_workspace_client" ON "guest_uploads" USING btree ("workspace_id","client","expires_at");