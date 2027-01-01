ALTER TABLE "local_agent" ADD COLUMN "prompt_by" text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE "local_agent" ADD COLUMN "prompt_history" jsonb DEFAULT '[]'::jsonb NOT NULL;