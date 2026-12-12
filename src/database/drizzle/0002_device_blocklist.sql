CREATE TABLE IF NOT EXISTS "Device" (
	"id" text PRIMARY KEY NOT NULL,
	"label" text DEFAULT 'Scanner' NOT NULL,
	"deviceId" text,
	"appVersion" text,
	"lastIp" text,
	"firstSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	"lastSeenAt" timestamp with time zone DEFAULT now() NOT NULL,
	"blocked" boolean DEFAULT false NOT NULL,
	"blockedAt" timestamp with time zone,
	"blockedBy" text,
	"blockReason" text
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "Device_blocked_idx" ON "Device" USING btree ("blocked" bool_ops);