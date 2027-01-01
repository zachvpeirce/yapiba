ALTER TABLE "automation_run" ADD COLUMN "reason" text;--> statement-breakpoint
ALTER TABLE "conversation" ADD COLUMN "rule_mark" jsonb;--> statement-breakpoint
ALTER TABLE "draft" ADD COLUMN "origin" jsonb;