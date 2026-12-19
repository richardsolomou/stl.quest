ALTER TABLE "requests" ALTER COLUMN "owner_user_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ALTER COLUMN "tracking_token" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD CONSTRAINT "requests_requester_check" CHECK ("requests"."owner_user_id" IS NOT NULL OR ("requests"."contact_name" IS NOT NULL AND "requests"."contact_email" IS NOT NULL));