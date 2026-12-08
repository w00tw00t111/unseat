CREATE TABLE "canned_response_prefs" (
	"user_id" uuid NOT NULL,
	"response_id" uuid NOT NULL,
	"favorite" boolean DEFAULT false NOT NULL,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canned_response_prefs_user_id_response_id_pk" PRIMARY KEY("user_id","response_id")
);
--> statement-breakpoint
CREATE TABLE "canned_responses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"title" text NOT NULL,
	"category" text,
	"shortcut" text,
	"body_html" text NOT NULL,
	"body_text" text DEFAULT '' NOT NULL,
	"scope" text NOT NULL,
	"team_id" uuid,
	"owner_id" uuid,
	"created_by" uuid,
	"use_for" text DEFAULT 'both' NOT NULL,
	"use_count" integer DEFAULT 0 NOT NULL,
	"last_used_at" timestamp with time zone,
	"suggested_at" timestamp with time zone,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "canned_responses_scope_check" CHECK ("canned_responses"."scope" in ('everyone', 'team', 'personal')),
	CONSTRAINT "canned_responses_use_for_check" CHECK ("canned_responses"."use_for" in ('reply', 'note', 'both')),
	CONSTRAINT "canned_responses_title_length" CHECK (char_length("canned_responses"."title") between 1 and 120),
	CONSTRAINT "canned_responses_scope_shape" CHECK (("canned_responses"."scope" = 'team') = ("canned_responses"."team_id" is not null) and ("canned_responses"."scope" = 'personal') = ("canned_responses"."owner_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "canned_response_prefs" ADD CONSTRAINT "canned_response_prefs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canned_response_prefs" ADD CONSTRAINT "canned_response_prefs_response_id_canned_responses_id_fk" FOREIGN KEY ("response_id") REFERENCES "public"."canned_responses"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canned_responses" ADD CONSTRAINT "canned_responses_team_id_teams_id_fk" FOREIGN KEY ("team_id") REFERENCES "public"."teams"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canned_responses" ADD CONSTRAINT "canned_responses_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "canned_responses" ADD CONSTRAINT "canned_responses_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "canned_responses_scope_idx" ON "canned_responses" USING btree ("scope","team_id");--> statement-breakpoint
CREATE INDEX "canned_responses_owner_idx" ON "canned_responses" USING btree ("owner_id");