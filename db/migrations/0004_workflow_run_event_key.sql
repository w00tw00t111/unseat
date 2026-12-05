ALTER TABLE "workflow_runs" ADD COLUMN "trigger" text NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_runs" ADD COLUMN "event_key" text;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_runs_event_uidx" ON "workflow_runs" USING btree ("workflow_id","ticket_id","event_key") WHERE "workflow_runs"."event_key" is not null;