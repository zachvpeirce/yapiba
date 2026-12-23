CREATE TABLE "push_reminded" (
	"owner_id" text NOT NULL,
	"device_id" text NOT NULL,
	"key" text NOT NULL,
	"at" timestamp with time zone NOT NULL,
	CONSTRAINT "push_reminded_owner_id_device_id_key_pk" PRIMARY KEY("owner_id","device_id","key")
);
--> statement-breakpoint
ALTER TABLE "push_reminded" ADD CONSTRAINT "push_reminded_owner_id_user_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."user"("id") ON DELETE cascade ON UPDATE no action;