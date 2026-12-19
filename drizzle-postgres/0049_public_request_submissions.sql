ALTER TABLE "operations" DROP CONSTRAINT "operations_kind_check";--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "intake" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "quote_json" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "confirmation_token_hash" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "contact_confirmed_at" bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "requests_confirmation_token_hash_unique" ON "requests" USING btree ("confirmation_token_hash");--> statement-breakpoint
CREATE INDEX "requests_workspace_intake_created" ON "requests" USING btree ("workspace_id","intake","created_at");--> statement-breakpoint
CREATE INDEX "requests_workspace_contact_email" ON "requests" USING btree ("workspace_id","contact_email");--> statement-breakpoint
ALTER TABLE "operations" ADD CONSTRAINT "operations_kind_check" CHECK ("operations"."kind" IN ('move', 'delete', 'upload', 'attach', 'repeat', 'guestUpload'));