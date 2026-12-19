ALTER TABLE "requests" ADD COLUMN "contact_name" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "contact_email" text;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "tracking_token" text DEFAULT rtrim(translate(encode(sha256(convert_to(gen_random_uuid()::text || gen_random_uuid()::text, 'UTF8')), 'base64'), '+/', '-_'), '=');--> statement-breakpoint
CREATE UNIQUE INDEX "requests_tracking_token_unique" ON "requests" USING btree ("tracking_token");