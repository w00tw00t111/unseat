CREATE TABLE "ticket_view_prefs" (
	"user_id" uuid NOT NULL,
	"view_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_view_prefs_user_id_view_id_pk" PRIMARY KEY("user_id","view_id")
);
--> statement-breakpoint
CREATE TABLE "ticket_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"visibility" text DEFAULT 'private' NOT NULL,
	"created_by" uuid,
	"conditions" jsonb NOT NULL,
	"sort" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ticket_views_visibility_check" CHECK ("ticket_views"."visibility" in ('private', 'shared')),
	CONSTRAINT "ticket_views_name_length" CHECK (char_length("ticket_views"."name") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "field_definitions" ADD COLUMN "depends_on" text;--> statement-breakpoint
ALTER TABLE "ticket_view_prefs" ADD CONSTRAINT "ticket_view_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_view_prefs" ADD CONSTRAINT "ticket_view_prefs_view_id_ticket_views_id_fk" FOREIGN KEY ("view_id") REFERENCES "public"."ticket_views"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ticket_views" ADD CONSTRAINT "ticket_views_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "ticket_view_prefs_one_default_uidx" ON "ticket_view_prefs" USING btree ("user_id") WHERE "ticket_view_prefs"."is_default";--> statement-breakpoint
CREATE INDEX "ticket_views_created_by_idx" ON "ticket_views" USING btree ("created_by");--> statement-breakpoint
CREATE INDEX "ticket_views_visibility_idx" ON "ticket_views" USING btree ("visibility");