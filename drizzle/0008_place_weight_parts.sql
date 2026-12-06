-- Разбор веса места по частям — для админки (как посчитан вес). Формула теперь живёт только здесь:
-- compute_place_weight берёт итог из place_weight_parts, поэтому разбор и вес не разойдутся.

CREATE FUNCTION place_weight_parts(pid text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH c AS (SELECT * FROM place_weight_config),
  p AS (SELECT * FROM places WHERE id = pid),
  -- категория: максимум по колонке category и тегам места
  cat AS (
    SELECT s.k, (c.category_scores ->> s.k)::real AS score
    FROM c, p, LATERAL (SELECT p.category AS k UNION ALL SELECT tag_key FROM place_tags WHERE place_id = pid) s
    WHERE c.category_scores ? s.k
    ORDER BY 2 DESC LIMIT 1),
  v AS (
    SELECT
      coalesce((SELECT score FROM cat), 0) AS category_score,
      (SELECT k FROM cat) AS category_key,
      -- оценки: без оценок 0.5, к средней (1..10 → 0..1) двигаемся с уверенностью n / (n + K)
      0.5 + CASE WHEN p.rating_count > 0
        THEN (p.rating_sum::real / p.rating_count / 10 - 0.5) * p.rating_count / (p.rating_count + c.ratings_k)
        ELSE 0 END AS ratings_score,
      p.rating_count,
      CASE WHEN p.rating_count > 0 THEN round(p.rating_sum::numeric / p.rating_count, 1) END AS rating_average,
      c.ratings_k,
      coalesce((c.tier_scores ->> coalesce(p.tier, c.tier_default))::real, 0) AS tier_score,
      p.tier AS tier_set,
      coalesce(p.tier, c.tier_default) AS tier_used,
      (SELECT count(*) FROM place_media WHERE place_id = pid) AS photo_count,
      c.share_category, c.share_ratings, c.share_tier, c.share_photos
    FROM p, c)
  SELECT jsonb_build_object(
    'weight', (share_category * category_score + share_ratings * ratings_score + share_tier * tier_score
               + share_photos * CASE WHEN photo_count > 0 THEN 1 ELSE 0 END)::real,
    'category', jsonb_build_object('share', share_category, 'score', category_score, 'key', category_key),
    'ratings', jsonb_build_object('share', share_ratings, 'score', ratings_score, 'count', rating_count,
                                  'average', rating_average, 'k', ratings_k),
    'tier', jsonb_build_object('share', share_tier, 'score', tier_score, 'tier', tier_set, 'used', tier_used),
    'photos', jsonb_build_object('share', share_photos, 'score', CASE WHEN photo_count > 0 THEN 1 ELSE 0 END,
                                 'count', photo_count))
  FROM v
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION compute_place_weight(pid text) RETURNS real LANGUAGE sql STABLE AS $$
  SELECT (place_weight_parts(pid) ->> 'weight')::real
$$;
