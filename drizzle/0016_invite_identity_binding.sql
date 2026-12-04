ALTER TABLE "invitations" ADD COLUMN "target_user_id" uuid;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "target_employee_id" uuid;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "grants_owner" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_org_employee_fk" FOREIGN KEY ("organization_id","target_employee_id") REFERENCES "public"."employees"("organization_id","id") ON DELETE cascade ON UPDATE no action;