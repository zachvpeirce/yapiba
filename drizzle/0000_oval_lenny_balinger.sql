CREATE TABLE "account" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "agent" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "agent_token" (
	"hash" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"agent_id" text NOT NULL,
	"prefix" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"who_kind" text NOT NULL,
	"who_id" text NOT NULL,
	"action" text NOT NULL,
	"target" text,
	"result" text NOT NULL,
	"detail" jsonb
);
--> statement-breakpoint
CREATE TABLE "automation_rule" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"yaml" text NOT NULL,
	"trigger_kinds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"last_run_at" timestamp with time zone,
	"last_status" text,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "automation_rule_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "automation_run" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_id" text NOT NULL,
	"rule_id" text NOT NULL,
	"trigger_kind" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" text,
	"target_label" text,
	"status" text NOT NULL,
	"dry_run" boolean DEFAULT false NOT NULL,
	"steps_trace" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "beeper_connection" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"access_token" text NOT NULL,
	"send_enabled" boolean DEFAULT false NOT NULL,
	"accounts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_identity" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"channel" text NOT NULL,
	"handle" text NOT NULL,
	"normalised" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"contact_id" text,
	"confirmed" boolean DEFAULT false NOT NULL,
	"on_contact" boolean DEFAULT false NOT NULL,
	"candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rejected" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_identity_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "channel_setting" (
	"owner_id" text NOT NULL,
	"channel" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_setting_owner_id_channel_pk" PRIMARY KEY("owner_id","channel")
);
--> statement-breakpoint
CREATE TABLE "conversation" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"account_id" text NOT NULL,
	"chat_id" text NOT NULL,
	"channel" text NOT NULL,
	"kind" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"last_activity" timestamp with time zone,
	"unread_count" integer DEFAULT 0 NOT NULL,
	"seen_at" timestamp with time zone,
	"no_reply_at" timestamp with time zone,
	"needs_reply_at" timestamp with time zone,
	"marked_unread" boolean DEFAULT false NOT NULL,
	"no_replies" boolean DEFAULT false NOT NULL,
	"last_message_at" timestamp with time zone,
	"last_text" text DEFAULT '' NOT NULL,
	"last_sender_id" text,
	"last_from_me" boolean,
	"last_deleted" boolean DEFAULT false NOT NULL,
	"their_last_at" timestamp with time zone,
	"soon" text,
	"automated" boolean DEFAULT false NOT NULL,
	"expect_replies" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "draft" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"person_id" text,
	"text" text NOT NULL,
	"why" text DEFAULT '' NOT NULL,
	"by" text NOT NULL,
	"rule_id" text,
	"dedupe_key" text,
	"based_on_message_at" timestamp with time zone,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "draft_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "google_connection" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"refresh_token" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"sync_token" text,
	"groups" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"decisions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"report" jsonb,
	"last_run_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "google_contact" (
	"owner_id" text NOT NULL,
	"resource_name" text NOT NULL,
	"person_id" text,
	"record" jsonb NOT NULL,
	"base" jsonb,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_contact_owner_id_resource_name_pk" PRIMARY KEY("owner_id","resource_name")
);
--> statement-breakpoint
CREATE TABLE "ingest_state" (
	"owner_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"fingerprint" text,
	"newest_at" timestamp with time zone,
	"oldest_cursor" text,
	"backfill_to" timestamp with time zone,
	"backfill" text,
	"backfill_checked_at" timestamp with time zone,
	"last_success_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ingest_state_owner_id_conversation_id_pk" PRIMARY KEY("owner_id","conversation_id")
);
--> statement-breakpoint
CREATE TABLE "local_agent" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"kind" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"provider_id" text NOT NULL,
	"model" text,
	"scopes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"context_config" jsonb NOT NULL,
	"system_prompt" text DEFAULT '' NOT NULL,
	"user_prompt_template" text DEFAULT '' NOT NULL,
	"output_mode" text DEFAULT 'text' NOT NULL,
	"output_schema" jsonb,
	"decision_preset" text,
	"decision_questions" jsonb,
	"temperature_tenths" integer,
	"max_tokens" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "local_agent_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "message" (
	"owner_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"id" text NOT NULL,
	"sender_id" text,
	"from_me" boolean DEFAULT false NOT NULL,
	"at" timestamp with time zone NOT NULL,
	"text" text DEFAULT '' NOT NULL,
	"reaction" boolean DEFAULT false NOT NULL,
	"reactions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"my_reactions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"reply_to_id" text,
	"edited" boolean DEFAULT false NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"receipt" text,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_owner_id_conversation_id_id_pk" PRIMARY KEY("owner_id","conversation_id","id")
);
--> statement-breakpoint
CREATE TABLE "model_provider" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"base_url" text NOT NULL,
	"api_key" text,
	"key_hint" text,
	"default_model" text DEFAULT '' NOT NULL,
	"allow_external_private_data" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "model_provider_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "outbox" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"text" text NOT NULL,
	"file" jsonb,
	"state" text NOT NULL,
	"wanted_at" timestamp with time zone,
	"send_at" timestamp with time zone,
	"their_at" timestamp with time zone,
	"handed_at" timestamp with time zone,
	"chat_id" text,
	"pending_id" text,
	"reply_to_id" text,
	"message_id" text,
	"problem" text,
	"cleared" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "outbox_file" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"name" text NOT NULL,
	"mime_type" text NOT NULL,
	"data" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbox_file_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "owner_claim" (
	"id" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"sub" text NOT NULL,
	"email" text NOT NULL,
	"claimed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "participant" (
	"owner_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"identity_id" text NOT NULL,
	CONSTRAINT "participant_owner_id_conversation_id_identity_id_pk" PRIMARY KEY("owner_id","conversation_id","identity_id")
);
--> statement-breakpoint
CREATE TABLE "pending_owner_claim" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"provider_id" text NOT NULL,
	"sub" text NOT NULL,
	"email" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "person" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "person_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "reply_decision" (
	"owner_id" text NOT NULL,
	"id" integer GENERATED ALWAYS AS IDENTITY (sequence name "reply_decision_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"decided_at" timestamp with time zone DEFAULT now() NOT NULL,
	"action" text NOT NULL,
	"how" text DEFAULT 'tap' NOT NULL,
	"conversation_id" text,
	"contact_id" text,
	"message_at" timestamp with time zone,
	"channel" text,
	"kind" text,
	"saved" boolean,
	"tier" text,
	"showed_waiting" boolean,
	"automated" boolean,
	"soon" text,
	"rules" integer NOT NULL,
	"undone_at" timestamp with time zone,
	CONSTRAINT "reply_decision_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "session" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "session_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "task" (
	"owner_id" text NOT NULL,
	"id" text NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "task_owner_id_id_pk" PRIMARY KEY("owner_id","id")
);
--> statement-breakpoint
CREATE TABLE "tier_setting" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"data" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "verification" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "account" ADD CONSTRAINT "account_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent" ADD CONSTRAINT "agent_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agent_token" ADD CONSTRAINT "agent_token_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_rule" ADD CONSTRAINT "automation_rule_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "automation_run" ADD CONSTRAINT "automation_run_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "beeper_connection" ADD CONSTRAINT "beeper_connection_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_identity" ADD CONSTRAINT "channel_identity_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "channel_setting" ADD CONSTRAINT "channel_setting_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation" ADD CONSTRAINT "conversation_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "draft" ADD CONSTRAINT "draft_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_connection" ADD CONSTRAINT "google_connection_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_contact" ADD CONSTRAINT "google_contact_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ingest_state" ADD CONSTRAINT "ingest_state_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "local_agent" ADD CONSTRAINT "local_agent_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message" ADD CONSTRAINT "message_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "model_provider" ADD CONSTRAINT "model_provider_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox" ADD CONSTRAINT "outbox_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "outbox_file" ADD CONSTRAINT "outbox_file_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "participant" ADD CONSTRAINT "participant_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "person" ADD CONSTRAINT "person_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reply_decision" ADD CONSTRAINT "reply_decision_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "session" ADD CONSTRAINT "session_user_id_user_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "task" ADD CONSTRAINT "task_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tier_setting" ADD CONSTRAINT "tier_setting_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agent_token_agent" ON "agent_token" USING btree ("owner_id","agent_id");--> statement-breakpoint
CREATE INDEX "audit_event_owner_at" ON "audit_event" USING btree ("owner_id","at");--> statement-breakpoint
CREATE INDEX "automation_run_owner_rule" ON "automation_run" USING btree ("owner_id","rule_id","started_at");--> statement-breakpoint
CREATE INDEX "automation_run_started" ON "automation_run" USING btree ("started_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_identity_handle" ON "channel_identity" USING btree ("owner_id","channel","normalised");--> statement-breakpoint
CREATE INDEX "channel_identity_contact" ON "channel_identity" USING btree ("owner_id","contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "conversation_chat" ON "conversation" USING btree ("owner_id","account_id","chat_id");--> statement-breakpoint
CREATE INDEX "conversation_recent" ON "conversation" USING btree ("owner_id","last_message_at","id");--> statement-breakpoint
CREATE INDEX "draft_owner_conversation" ON "draft" USING btree ("owner_id","conversation_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "local_agent_owner_slug" ON "local_agent" USING btree ("owner_id","slug");--> statement-breakpoint
CREATE INDEX "message_recent" ON "message" USING btree ("owner_id","conversation_id","at","id");--> statement-breakpoint
CREATE INDEX "outbox_conversation" ON "outbox" USING btree ("owner_id","conversation_id");--> statement-breakpoint
CREATE INDEX "participant_identity" ON "participant" USING btree ("owner_id","identity_id");--> statement-breakpoint
CREATE INDEX "reply_decision_conversation" ON "reply_decision" USING btree ("owner_id","conversation_id");