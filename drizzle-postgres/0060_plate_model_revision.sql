ALTER TABLE "plate_items" ADD COLUMN "model_revision" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "requests" ADD COLUMN "model_revision" integer DEFAULT 0 NOT NULL;