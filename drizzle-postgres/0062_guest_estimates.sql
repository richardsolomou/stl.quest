CREATE UNIQUE INDEX "guest_uploads_workspace_id_unique" ON "guest_uploads" USING btree ("workspace_id","id");--> statement-breakpoint
CREATE TABLE "guest_estimates" (
	"workspace_id" text NOT NULL,
	"upload_id" text NOT NULL,
	"preset_id" text NOT NULL,
	"preset_digest" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"requested_at" bigint NOT NULL,
	"claim_id" text,
	"claimed_at" bigint,
	"lease_expires_at" bigint,
	"seconds" double precision,
	"grams" double precision,
	"engine_version" text,
	"failure_code" text,
	"failure_detail" text,
	"completed_at" bigint,
	CONSTRAINT "guest_estimates_workspace_id_upload_id_pk" PRIMARY KEY("workspace_id","upload_id"),
	CONSTRAINT "guest_estimates_status_check" CHECK ("guest_estimates"."status" IN ('waiting', 'claimed', 'done', 'failed')),
	CONSTRAINT "guest_estimates_failure_code_check" CHECK ("guest_estimates"."failure_code" IN ('unsupported_model', 'invalid_preset', 'timeout', 'out_of_memory', 'engine_error', 'abandoned') OR "guest_estimates"."failure_code" IS NULL)
);
--> statement-breakpoint
ALTER TABLE "guest_estimates" ADD CONSTRAINT "guest_estimates_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_estimates" ADD CONSTRAINT "guest_estimates_workspace_upload_fk" FOREIGN KEY ("workspace_id","upload_id") REFERENCES "public"."guest_uploads"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "guest_estimates" ADD CONSTRAINT "guest_estimates_workspace_preset_fk" FOREIGN KEY ("workspace_id","preset_id") REFERENCES "public"."quoting_presets"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "guest_estimates_workspace_claim_unique" ON "guest_estimates" USING btree ("workspace_id","claim_id");--> statement-breakpoint
CREATE INDEX "guest_estimates_workspace_status" ON "guest_estimates" USING btree ("workspace_id","status","requested_at");
