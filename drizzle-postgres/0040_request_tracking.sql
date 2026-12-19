ALTER TABLE "requests" ADD COLUMN "contact_name" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "contact_email" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "tracking_token" text;--> statement-breakpoint
CREATE UNIQUE INDEX "requests_tracking_token_unique" ON "requests" USING btree ("tracking_token");