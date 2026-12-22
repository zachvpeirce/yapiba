CREATE TABLE "carddav_connection" (
	"owner_id" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"book_url" text NOT NULL,
	"username" text NOT NULL,
	"password" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"decisions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"report" jsonb,
	"last_run_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "carddav_contact" (
	"owner_id" text NOT NULL,
	"href" text NOT NULL,
	"etag" text NOT NULL,
	"card" text NOT NULL,
	"deleted" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "carddav_contact_owner_id_href_pk" PRIMARY KEY("owner_id","href")
);
--> statement-breakpoint
CREATE TABLE "contact_sync_link" (
	"owner_id" text NOT NULL,
	"provider" text NOT NULL,
	"external_id" text NOT NULL,
	"person_id" text NOT NULL,
	"base" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_sync_link_owner_id_provider_external_id_pk" PRIMARY KEY("owner_id","provider","external_id")
);
--> statement-breakpoint
ALTER TABLE "carddav_connection" ADD CONSTRAINT "carddav_connection_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "carddav_contact" ADD CONSTRAINT "carddav_contact_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_sync_link" ADD CONSTRAINT "contact_sync_link_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
-- Added by hand: links made before this table existed are kept.
INSERT INTO "contact_sync_link" ("owner_id", "provider", "external_id", "person_id", "base")
SELECT "owner_id", 'google', "resource_name", "person_id", "base" FROM "google_contact" WHERE "person_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "google_contact" DROP COLUMN "person_id";--> statement-breakpoint
ALTER TABLE "google_contact" DROP COLUMN "base";