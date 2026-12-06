CREATE TABLE "recommendation_config" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"onboarding_min_ratings" smallint DEFAULT 10 NOT NULL,
	"onboarding_places" smallint DEFAULT 20 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recommendation_config_single_row" CHECK ("recommendation_config"."id")
);
--> statement-breakpoint
CREATE TABLE "user_interests" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"categories" text[] DEFAULT '{}' NOT NULL,
	"companions" text[] DEFAULT '{}' NOT NULL,
	"religions" text[] DEFAULT '{}' NOT NULL,
	"transport" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_interests_companions_check" CHECK ("user_interests"."companions" <@ ARRAY['solo','couple','kids','dog','accessible']::text[]),
	CONSTRAINT "user_interests_transport_check" CHECK ("user_interests"."transport" in ('car','public'))
);
--> statement-breakpoint
ALTER TABLE "user_interests" ADD CONSTRAINT "user_interests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
INSERT INTO "recommendation_config" DEFAULT VALUES;
--> statement-breakpoint
CREATE TRIGGER user_interests_set_updated_at BEFORE UPDATE ON user_interests
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER recommendation_config_set_updated_at BEFORE UPDATE ON recommendation_config
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
