CREATE TABLE "estimate_jobs" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"request_id" text NOT NULL,
	"preset_id" text NOT NULL,
	"preset_digest" text NOT NULL,
	"model_path" text NOT NULL,
	"status" text NOT NULL,
	"attempts" integer NOT NULL,
	"claimed_at" bigint NOT NULL,
	"lease_expires_at" bigint NOT NULL,
	"seconds" double precision,
	"grams" double precision,
	"engine_version" text,
	"failure_code" text,
	"failure_detail" text,
	"completed_at" bigint,
	CONSTRAINT "estimate_jobs_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "estimate_jobs_status_check" CHECK ("estimate_jobs"."status" IN ('claimed', 'done', 'failed')),
	CONSTRAINT "estimate_jobs_failure_code_check" CHECK ("estimate_jobs"."failure_code" IN ('unsupported_model', 'invalid_preset', 'timeout', 'out_of_memory', 'engine_error', 'abandoned') OR "estimate_jobs"."failure_code" IS NULL)
);
--> statement-breakpoint
CREATE TABLE "quoting_presets" (
	"workspace_id" text NOT NULL,
	"id" text NOT NULL,
	"position" integer NOT NULL,
	"name" text NOT NULL,
	"printer_id" text,
	"engine" text NOT NULL,
	"machine_profile" text NOT NULL,
	"process_profile" text NOT NULL,
	"filament_profile" text NOT NULL,
	"digest" text NOT NULL,
	"archived_at" bigint,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CONSTRAINT "quoting_presets_workspace_id_id_pk" PRIMARY KEY("workspace_id","id"),
	CONSTRAINT "quoting_presets_engine_check" CHECK ("quoting_presets"."engine" IN ('orcaslicer'))
);
--> statement-breakpoint
ALTER TABLE "estimate_jobs" ADD CONSTRAINT "estimate_jobs_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_jobs" ADD CONSTRAINT "estimate_jobs_workspace_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."requests"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "estimate_jobs" ADD CONSTRAINT "estimate_jobs_workspace_preset_fk" FOREIGN KEY ("workspace_id","preset_id") REFERENCES "public"."quoting_presets"("workspace_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_presets" ADD CONSTRAINT "quoting_presets_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "quoting_presets" ADD CONSTRAINT "quoting_presets_workspace_printer_fk" FOREIGN KEY ("workspace_id","printer_id") REFERENCES "public"."printers"("workspace_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "estimate_jobs_workspace_request_unique" ON "estimate_jobs" USING btree ("workspace_id","request_id");--> statement-breakpoint
CREATE INDEX "estimate_jobs_workspace_preset" ON "estimate_jobs" USING btree ("workspace_id","preset_id");--> statement-breakpoint
CREATE INDEX "quoting_presets_position" ON "quoting_presets" USING btree ("workspace_id","position");