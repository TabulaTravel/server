CREATE TABLE "place_weight_config" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"share_category" real DEFAULT 0.3 NOT NULL,
	"share_ratings" real DEFAULT 0.3 NOT NULL,
	"share_tier" real DEFAULT 0.25 NOT NULL,
	"share_photos" real DEFAULT 0.15 NOT NULL,
	"ratings_k" real DEFAULT 3 NOT NULL,
	"category_scores" jsonb DEFAULT '{"nationalPark":1,"unesco":1,"historical":0.8,"beach":0.6,"view":0.6,"hiking":0.5,"camping":0.4}'::jsonb NOT NULL,
	"tier_scores" jsonb DEFAULT '{"S":0.3,"M":0.6,"L":1}'::jsonb NOT NULL,
	"tier_default" text DEFAULT 'M' NOT NULL,
	"photos_full" smallint DEFAULT 3 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "place_weight_config_single_row" CHECK ("place_weight_config"."id")
);
