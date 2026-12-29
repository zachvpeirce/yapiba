CREATE TABLE "automation_pending" (
	"owner_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"first_at" timestamp with time zone NOT NULL,
	"latest_at" timestamp with time zone NOT NULL,
	"message" jsonb NOT NULL,
	"due_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_pending_owner_id_rule_id_conversation_id_pk" PRIMARY KEY("owner_id","rule_id","conversation_id")
);
--> statement-breakpoint
ALTER TABLE "automation_pending" ADD CONSTRAINT "automation_pending_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "automation_pending_due" ON "automation_pending" USING btree ("due_at");