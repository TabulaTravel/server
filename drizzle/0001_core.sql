CREATE TABLE "area_translations" (
	"area_id" bigint NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"content_hash" text GENERATED ALWAYS AS (md5(coalesce(name, ''))) STORED NOT NULL,
	"source_hash" text,
	CONSTRAINT "area_translations_area_id_locale_pk" PRIMARY KEY("area_id","locale")
);
--> statement-breakpoint
CREATE TABLE "areas" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "areas_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"parent_id" bigint,
	"kind" text NOT NULL,
	"slug" text NOT NULL,
	"path" text DEFAULT '' NOT NULL,
	"boundary" geography(MultiPolygon,4326),
	"timezone" text,
	"sort" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "areas_slug_unique" UNIQUE("slug"),
	CONSTRAINT "areas_kind_check" CHECK ("areas"."kind" in ('country','region','city','district')),
	CONSTRAINT "areas_parent_check" CHECK (("areas"."kind" = 'country') = ("areas"."parent_id" is null))
);
--> statement-breakpoint
CREATE TABLE "locales" (
	"code" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"is_required" boolean DEFAULT false NOT NULL,
	"sort" smallint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tag_group_translations" (
	"group_key" text NOT NULL,
	"locale" text NOT NULL,
	"label" text NOT NULL,
	"content_hash" text GENERATED ALWAYS AS (md5(coalesce(label, ''))) STORED NOT NULL,
	"source_hash" text,
	CONSTRAINT "tag_group_translations_group_key_locale_pk" PRIMARY KEY("group_key","locale")
);
--> statement-breakpoint
CREATE TABLE "tag_groups" (
	"key" text PRIMARY KEY NOT NULL,
	"sort" smallint DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "tag_translations" (
	"tag_key" text NOT NULL,
	"locale" text NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"content_hash" text GENERATED ALWAYS AS (md5(coalesce(label, '') || E'\n' || coalesce(description, ''))) STORED NOT NULL,
	"source_hash" text,
	CONSTRAINT "tag_translations_tag_key_locale_pk" PRIMARY KEY("tag_key","locale")
);
--> statement-breakpoint
CREATE TABLE "tags" (
	"key" text PRIMARY KEY NOT NULL,
	"group_key" text NOT NULL,
	"icon" text,
	"color" text,
	"sort" smallint DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"ai_hint" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tags_key_group_unique" UNIQUE("key","group_key")
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"user_id" uuid NOT NULL,
	"plan" text NOT NULL,
	"source" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_source_check" CHECK ("subscriptions"."source" in ('manual','store','web'))
);
--> statement-breakpoint
CREATE TABLE "user_roles" (
	"user_id" uuid NOT NULL,
	"role" text NOT NULL,
	"granted_by" uuid,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_roles_user_id_role_pk" PRIMARY KEY("user_id","role"),
	CONSTRAINT "user_roles_role_check" CHECK ("user_roles"."role" in ('guide','moderator','admin'))
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"firebase_uid" text,
	"email" text,
	"email_verified" boolean DEFAULT false NOT NULL,
	"first_name" text,
	"last_name" text,
	"avatar_url" text,
	"locale" text DEFAULT 'en' NOT NULL,
	"color_theme" text DEFAULT 'light' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"rating_count" integer DEFAULT 0 NOT NULL,
	"rating_sum" integer DEFAULT 0 NOT NULL,
	"rating_sumsq" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone,
	CONSTRAINT "users_firebase_uid_unique" UNIQUE("firebase_uid"),
	CONSTRAINT "users_color_theme_check" CHECK ("users"."color_theme" in ('light','dark')),
	CONSTRAINT "users_status_check" CHECK ("users"."status" in ('active','banned','deleted')),
	CONSTRAINT "users_uid_check" CHECK ("users"."status" = 'deleted' or "users"."firebase_uid" is not null)
);
--> statement-breakpoint
CREATE TABLE "place_hours" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "place_hours_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"place_id" text NOT NULL,
	"season" text DEFAULT 'all' NOT NULL,
	"days" smallint[] NOT NULL,
	"holiday_eve" boolean DEFAULT false NOT NULL,
	"opens" time NOT NULL,
	"closes" time NOT NULL,
	CONSTRAINT "place_hours_season_check" CHECK ("place_hours"."season" in ('all','summer','winter')),
	CONSTRAINT "place_hours_days_check" CHECK (cardinality("place_hours"."days") > 0 and "place_hours"."days" <@ '{0,1,2,3,4,5,6}'::smallint[])
);
--> statement-breakpoint
CREATE TABLE "place_hours_notes" (
	"place_id" text NOT NULL,
	"locale" text NOT NULL,
	"note" text NOT NULL,
	"content_hash" text GENERATED ALWAYS AS (md5(coalesce(note, ''))) STORED NOT NULL,
	"source_hash" text,
	CONSTRAINT "place_hours_notes_place_id_locale_pk" PRIMARY KEY("place_id","locale")
);
--> statement-breakpoint
CREATE TABLE "place_prices" (
	"place_id" text NOT NULL,
	"audience" text NOT NULL,
	"amount" numeric(8, 2) NOT NULL,
	"currency" text DEFAULT 'ILS' NOT NULL,
	CONSTRAINT "place_prices_place_id_audience_pk" PRIMARY KEY("place_id","audience"),
	CONSTRAINT "place_prices_audience_check" CHECK ("place_prices"."audience" in ('adult','child','student','senior')),
	CONSTRAINT "place_prices_amount_check" CHECK ("place_prices"."amount" >= 0),
	CONSTRAINT "place_prices_currency_check" CHECK ("place_prices"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "place_slug_history" (
	"old_slug" text PRIMARY KEY NOT NULL,
	"place_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "place_tags" (
	"place_id" text NOT NULL,
	"tag_key" text NOT NULL,
	CONSTRAINT "place_tags_place_id_tag_key_pk" PRIMARY KEY("place_id","tag_key")
);
--> statement-breakpoint
CREATE TABLE "place_translations" (
	"place_id" text NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"short_description" text NOT NULL,
	"description" text NOT NULL,
	"is_machine" boolean DEFAULT true NOT NULL,
	"content_hash" text GENERATED ALWAYS AS (md5(coalesce(name, '') || E'\n' || coalesce(short_description, '') || E'\n' || coalesce(description, ''))) STORED NOT NULL,
	"source_hash" text,
	CONSTRAINT "place_translations_place_id_locale_pk" PRIMARY KEY("place_id","locale")
);
--> statement-breakpoint
CREATE TABLE "places" (
	"id" text PRIMARY KEY NOT NULL,
	"number" integer GENERATED BY DEFAULT AS IDENTITY (sequence name "places_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"slug" text NOT NULL,
	"status" text NOT NULL,
	"origin" text NOT NULL,
	"author_id" uuid,
	"area_id" bigint,
	"location" geography(Point,4326) NOT NULL,
	"category" text,
	"category_group" text GENERATED ALWAYS AS ('category') STORED NOT NULL,
	"min_visit_minutes" smallint,
	"best_months" smallint[] DEFAULT '{}' NOT NULL,
	"admission" text DEFAULT 'unknown' NOT NULL,
	"phone" text,
	"email" text,
	"website" text,
	"google_maps_url" text,
	"closed_source" text,
	"closed_checked_at" date,
	"ai_review" text DEFAULT 'auto' NOT NULL,
	"ai_review_reason" text,
	"last_checked_at" timestamp with time zone,
	"rating_count" integer DEFAULT 0 NOT NULL,
	"rating_sum" integer DEFAULT 0 NOT NULL,
	"tier" text,
	"weight" real DEFAULT 0 NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "places_number_unique" UNIQUE("number"),
	CONSTRAINT "places_slug_unique" UNIQUE("slug"),
	CONSTRAINT "places_status_check" CHECK ("places"."status" in ('draft','pending','published','rejected','hidden')),
	CONSTRAINT "places_origin_check" CHECK ("places"."origin" in ('team','import','guide','user')),
	CONSTRAINT "places_admission_check" CHECK ("places"."admission" in ('free','paid','unknown')),
	CONSTRAINT "places_ai_review_check" CHECK ("places"."ai_review" in ('auto','skip')),
	CONSTRAINT "places_tier_check" CHECK ("places"."tier" in ('S','M','L')),
	CONSTRAINT "places_min_visit_check" CHECK ("places"."min_visit_minutes" > 0),
	CONSTRAINT "places_best_months_check" CHECK ("places"."best_months" <@ '{1,2,3,4,5,6,7,8,9,10,11,12}'::smallint[]),
	CONSTRAINT "places_rating_check" CHECK ("places"."rating_count" >= 0 and "places"."rating_sum" >= "places"."rating_count")
);
--> statement-breakpoint
CREATE TABLE "media" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"kind" text DEFAULT 'photo' NOT NULL,
	"source_url" text,
	"storage_key" text,
	"storage_status" text DEFAULT 'external' NOT NULL,
	"mime" text,
	"size_bytes" integer,
	"sha256" text,
	"author" text,
	"license" text,
	"source_page" text,
	"uploaded_by" uuid,
	"width" integer,
	"height" integer,
	"duration_sec" integer,
	"status" text DEFAULT 'published' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_storage_key_unique" UNIQUE("storage_key"),
	CONSTRAINT "media_kind_check" CHECK ("media"."kind" in ('photo','audio')),
	CONSTRAINT "media_storage_status_check" CHECK ("media"."storage_status" in ('external','copied','broken')),
	CONSTRAINT "media_status_check" CHECK ("media"."status" in ('draft','pending','published','rejected','hidden')),
	CONSTRAINT "media_location_check" CHECK ("media"."source_url" is not null or "media"."storage_key" is not null),
	CONSTRAINT "media_copied_check" CHECK ("media"."storage_status" <> 'copied' or "media"."storage_key" is not null)
);
--> statement-breakpoint
CREATE TABLE "place_media" (
	"place_id" text NOT NULL,
	"media_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "place_media_place_id_media_id_pk" PRIMARY KEY("place_id","media_id")
);
--> statement-breakpoint
CREATE TABLE "favorites" (
	"user_id" uuid NOT NULL,
	"place_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "favorites_user_id_place_id_pk" PRIMARY KEY("user_id","place_id")
);
--> statement-breakpoint
CREATE TABLE "place_visits" (
	"user_id" uuid NOT NULL,
	"place_id" text NOT NULL,
	"source" text NOT NULL,
	"visited_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "place_visits_user_id_place_id_pk" PRIMARY KEY("user_id","place_id"),
	CONSTRAINT "place_visits_source_check" CHECK ("place_visits"."source" in ('rating','manual','geo'))
);
--> statement-breakpoint
CREATE TABLE "ratings" (
	"user_id" uuid NOT NULL,
	"place_id" text NOT NULL,
	"score" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ratings_user_id_place_id_pk" PRIMARY KEY("user_id","place_id"),
	CONSTRAINT "ratings_score_check" CHECK ("ratings"."score" between 1 and 10)
);
--> statement-breakpoint
CREATE TABLE "collection_group_items" (
	"group_id" uuid NOT NULL,
	"collection_id" uuid NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "collection_group_items_group_id_collection_id_pk" PRIMARY KEY("group_id","collection_id")
);
--> statement-breakpoint
CREATE TABLE "collection_group_translations" (
	"group_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"content_hash" text GENERATED ALWAYS AS (md5(coalesce(title, '') || E'\n' || coalesce(description, ''))) STORED NOT NULL,
	"source_hash" text,
	CONSTRAINT "collection_group_translations_group_id_locale_pk" PRIMARY KEY("group_id","locale")
);
--> statement-breakpoint
CREATE TABLE "collection_groups" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"slug" text NOT NULL,
	"status" text NOT NULL,
	"position" smallint DEFAULT 0 NOT NULL,
	"cover_media_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collection_groups_slug_unique" UNIQUE("slug"),
	CONSTRAINT "collection_groups_status_check" CHECK ("collection_groups"."status" in ('draft','pending','published','rejected','hidden'))
);
--> statement-breakpoint
CREATE TABLE "collection_places" (
	"collection_id" uuid NOT NULL,
	"place_id" text NOT NULL,
	"position" smallint NOT NULL,
	CONSTRAINT "collection_places_collection_id_place_id_pk" PRIMARY KEY("collection_id","place_id")
);
--> statement-breakpoint
CREATE TABLE "collection_translations" (
	"collection_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"short_description" text,
	"description" text,
	"content_hash" text GENERATED ALWAYS AS (md5(coalesce(title, '') || E'\n' || coalesce(short_description, '') || E'\n' || coalesce(description, ''))) STORED NOT NULL,
	"source_hash" text,
	CONSTRAINT "collection_translations_collection_id_locale_pk" PRIMARY KEY("collection_id","locale")
);
--> statement-breakpoint
CREATE TABLE "collections" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"slug" text NOT NULL,
	"kind" text NOT NULL,
	"status" text NOT NULL,
	"owner_id" uuid,
	"created_by" uuid,
	"cover_media_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "collections_slug_unique" UNIQUE("slug"),
	CONSTRAINT "collections_kind_check" CHECK ("collections"."kind" in ('editorial','personal')),
	CONSTRAINT "collections_status_check" CHECK ("collections"."status" in ('draft','pending','published','rejected','hidden')),
	CONSTRAINT "collections_owner_check" CHECK ("collections"."kind" = 'editorial' or "collections"."owner_id" is not null)
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "audit_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"actor_id" uuid,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "place_candidates" (
	"id" text PRIMARY KEY NOT NULL,
	"status" text,
	"kind" text,
	"tier" text,
	"batch" text,
	"stage" text,
	"source_key" text,
	"region" text,
	"location" geography(Point,4326),
	"name" jsonb,
	"sources" jsonb,
	"stages" jsonb,
	"website" text,
	"wikidata" text,
	"closure" jsonb,
	"extra" jsonb,
	"published_place_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "area_translations" ADD CONSTRAINT "area_translations_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "area_translations" ADD CONSTRAINT "area_translations_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "areas" ADD CONSTRAINT "areas_parent_id_areas_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."areas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_group_translations" ADD CONSTRAINT "tag_group_translations_group_key_tag_groups_key_fk" FOREIGN KEY ("group_key") REFERENCES "public"."tag_groups"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_group_translations" ADD CONSTRAINT "tag_group_translations_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_translations" ADD CONSTRAINT "tag_translations_tag_key_tags_key_fk" FOREIGN KEY ("tag_key") REFERENCES "public"."tags"("key") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tag_translations" ADD CONSTRAINT "tag_translations_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_group_key_tag_groups_key_fk" FOREIGN KEY ("group_key") REFERENCES "public"."tag_groups"("key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tags" ADD CONSTRAINT "tags_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_granted_by_users_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_hours" ADD CONSTRAINT "place_hours_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_hours_notes" ADD CONSTRAINT "place_hours_notes_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_hours_notes" ADD CONSTRAINT "place_hours_notes_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_prices" ADD CONSTRAINT "place_prices_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_slug_history" ADD CONSTRAINT "place_slug_history_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_tags" ADD CONSTRAINT "place_tags_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_tags" ADD CONSTRAINT "place_tags_tag_key_tags_key_fk" FOREIGN KEY ("tag_key") REFERENCES "public"."tags"("key") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_translations" ADD CONSTRAINT "place_translations_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_translations" ADD CONSTRAINT "place_translations_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_author_id_users_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_area_id_areas_id_fk" FOREIGN KEY ("area_id") REFERENCES "public"."areas"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "places" ADD CONSTRAINT "places_category_fk" FOREIGN KEY ("category","category_group") REFERENCES "public"."tags"("key","group_key") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media" ADD CONSTRAINT "media_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_media" ADD CONSTRAINT "place_media_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_media" ADD CONSTRAINT "place_media_media_id_media_id_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "favorites" ADD CONSTRAINT "favorites_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_visits" ADD CONSTRAINT "place_visits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_visits" ADD CONSTRAINT "place_visits_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ratings" ADD CONSTRAINT "ratings_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_group_items" ADD CONSTRAINT "collection_group_items_group_id_collection_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."collection_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_group_items" ADD CONSTRAINT "collection_group_items_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_group_translations" ADD CONSTRAINT "collection_group_translations_group_id_collection_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."collection_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_group_translations" ADD CONSTRAINT "collection_group_translations_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_groups" ADD CONSTRAINT "collection_groups_cover_media_id_media_id_fk" FOREIGN KEY ("cover_media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_places" ADD CONSTRAINT "collection_places_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_places" ADD CONSTRAINT "collection_places_place_id_places_id_fk" FOREIGN KEY ("place_id") REFERENCES "public"."places"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_translations" ADD CONSTRAINT "collection_translations_collection_id_collections_id_fk" FOREIGN KEY ("collection_id") REFERENCES "public"."collections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_translations" ADD CONSTRAINT "collection_translations_locale_locales_code_fk" FOREIGN KEY ("locale") REFERENCES "public"."locales"("code") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collections" ADD CONSTRAINT "collections_owner_id_users_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collections" ADD CONSTRAINT "collections_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collections" ADD CONSTRAINT "collections_cover_media_id_media_id_fk" FOREIGN KEY ("cover_media_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "place_candidates" ADD CONSTRAINT "place_candidates_published_place_id_places_id_fk" FOREIGN KEY ("published_place_id") REFERENCES "public"."places"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "areas_boundary_idx" ON "areas" USING gist ("boundary");--> statement-breakpoint
CREATE INDEX "areas_path_idx" ON "areas" USING btree ("path" text_pattern_ops);--> statement-breakpoint
CREATE INDEX "subscriptions_user_idx" ON "subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "place_hours_place_idx" ON "place_hours" USING btree ("place_id");--> statement-breakpoint
CREATE INDEX "place_tags_tag_idx" ON "place_tags" USING btree ("tag_key","place_id");--> statement-breakpoint
CREATE INDEX "place_translations_name_trgm_idx" ON "place_translations" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "place_translations_short_trgm_idx" ON "place_translations" USING gin ("short_description" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "places_location_idx" ON "places" USING gist ("location");--> statement-breakpoint
CREATE INDEX "places_status_area_idx" ON "places" USING btree ("status","area_id");--> statement-breakpoint
CREATE INDEX "places_category_idx" ON "places" USING btree ("category");--> statement-breakpoint
CREATE INDEX "media_source_url_idx" ON "media" USING btree ("source_url");--> statement-breakpoint
CREATE INDEX "place_media_order_idx" ON "place_media" USING btree ("place_id","position");--> statement-breakpoint
CREATE INDEX "ratings_place_idx" ON "ratings" USING btree ("place_id");--> statement-breakpoint
CREATE INDEX "collection_places_place_idx" ON "collection_places" USING btree ("place_id");--> statement-breakpoint
CREATE INDEX "collections_owner_idx" ON "collections" USING btree ("owner_id");--> statement-breakpoint
CREATE INDEX "audit_log_entity_idx" ON "audit_log" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "audit_log_actor_idx" ON "audit_log" USING btree ("actor_id","created_at");--> statement-breakpoint
CREATE INDEX "place_candidates_status_idx" ON "place_candidates" USING btree ("status");--> statement-breakpoint
CREATE INDEX "place_candidates_published_idx" ON "place_candidates" USING btree ("published_place_id");--> statement-breakpoint
CREATE VIEW "public"."public_places" AS (select "id", "number", "slug", "status", "origin", "author_id", "area_id", "location", "category", "category_group", "min_visit_minutes", "best_months", "admission", "phone", "email", "website", "google_maps_url", "closed_source", "closed_checked_at", "ai_review", "ai_review_reason", "last_checked_at", "rating_count", "rating_sum", "tier", "weight", "version", "published_at", "created_at", "updated_at" from "places" where ("places"."status" = 'published' and not exists (select 1 from users u where u.id = "places"."author_id" and u.status = 'banned')));