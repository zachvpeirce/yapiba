CREATE TABLE "chat_start" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"state" text NOT NULL,
	"chat_id" text,
	"account_id" text NOT NULL,
	"problem" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chat_start_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
ALTER TABLE "chat_start" ADD CONSTRAINT "chat_start_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;