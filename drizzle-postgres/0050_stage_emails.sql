CREATE TABLE "request_stage_emails" (
	"workspace_id" text NOT NULL,
	"request_id" text NOT NULL,
	"stage" text NOT NULL,
	"sent_at" bigint NOT NULL,
	CONSTRAINT "request_stage_emails_workspace_id_request_id_stage_pk" PRIMARY KEY("workspace_id","request_id","stage")
);
--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "contact_unsubscribed_at" bigint;--> statement-breakpoint
ALTER TABLE "request_stage_emails" ADD CONSTRAINT "request_stage_emails_workspace_id_organization_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "request_stage_emails" ADD CONSTRAINT "request_stage_emails_workspace_request_fk" FOREIGN KEY ("workspace_id","request_id") REFERENCES "public"."requests"("workspace_id","id") ON DELETE cascade ON UPDATE no action;