-- Вес места (places.weight, 0..1): категория, оценки, значимость (tier), фото. Формула — docs/recommendations.md, раздел 1.
-- Коэффициенты — в place_weight_config. Вес зависит только от самого места, поэтому пересчитывается триггерами
-- при каждом изменении: оценки (через счётчики places.rating_count/rating_sum), категория, tier, теги, фото.
-- Правка place_weight_config пересчитывает все места. Изменение weight не создаёт версию места и не меняет updated_at.

INSERT INTO place_weight_config DEFAULT VALUES;
--> statement-breakpoint

CREATE FUNCTION compute_place_weight(pid text) RETURNS real LANGUAGE sql STABLE AS $$
  SELECT (
      -- категория: максимум по колонке category и тегам места (теги других групп в category_scores не входят)
      c.share_category * coalesce((
        SELECT max((c.category_scores ->> k)::real)
        FROM (SELECT p.category AS k UNION ALL SELECT tag_key FROM place_tags WHERE place_id = p.id) s
      ), 0)
      -- оценки: без оценок 0.5, к средней (1..10 → 0..1) двигаемся с уверенностью n / (n + K)
      + c.share_ratings * (0.5 + CASE WHEN p.rating_count > 0
          THEN (p.rating_sum::real / p.rating_count / 10 - 0.5) * p.rating_count / (p.rating_count + c.ratings_k)
          ELSE 0 END)
      + c.share_tier * coalesce((c.tier_scores ->> coalesce(p.tier, c.tier_default))::real, 0)
      + c.share_photos * (
        SELECT CASE WHEN count(*) = 0 THEN 0 WHEN count(*) < c.photos_full THEN 0.5 ELSE 1 END
        FROM place_media WHERE place_id = p.id)
    )::real
  FROM places p CROSS JOIN place_weight_config c
  WHERE p.id = pid
$$;
--> statement-breakpoint

-- Записывает вес, только если он изменился (без лишних обновлений строки)
CREATE FUNCTION refresh_place_weight(pid text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE w real := compute_place_weight(pid);
BEGIN
  UPDATE places SET weight = w WHERE id = pid AND weight IS DISTINCT FROM w;
END $$;
--> statement-breakpoint

-- Ручной пересчёт всех мест: SELECT refresh_all_place_weights();
CREATE FUNCTION refresh_all_place_weights() RETURNS integer LANGUAGE plpgsql AS $$
DECLARE n integer;
BEGIN
  UPDATE places SET weight = w.weight
  FROM (SELECT id, compute_place_weight(id) AS weight FROM places) w
  WHERE places.id = w.id AND places.weight IS DISTINCT FROM w.weight;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;
--> statement-breakpoint

-- Место: новая оценка меняет rating_count/rating_sum (триггер по ratings), поэтому отдельный триггер на ratings не нужен.
-- weight в списке колонок нет — своё обновление триггер не вызывает
CREATE FUNCTION places_refresh_weight() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM refresh_place_weight(NEW.id);
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER places_refresh_weight AFTER INSERT OR UPDATE OF category, tier, rating_count, rating_sum ON places
  FOR EACH ROW EXECUTE FUNCTION places_refresh_weight();
--> statement-breakpoint

-- Теги и фото: пересчёт места, к которому относится строка
CREATE FUNCTION place_child_refresh_weight() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM refresh_place_weight(OLD.place_id);
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND (TG_OP = 'INSERT' OR NEW.place_id IS DISTINCT FROM OLD.place_id) THEN
    PERFORM refresh_place_weight(NEW.place_id);
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER place_tags_refresh_weight AFTER INSERT OR UPDATE OR DELETE ON place_tags
  FOR EACH ROW EXECUTE FUNCTION place_child_refresh_weight();
--> statement-breakpoint
CREATE TRIGGER place_media_refresh_weight AFTER INSERT OR DELETE ON place_media
  FOR EACH ROW EXECUTE FUNCTION place_child_refresh_weight();
--> statement-breakpoint

-- Смена коэффициентов — пересчёт всех мест
CREATE FUNCTION place_weight_config_refresh() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM refresh_all_place_weights();
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER place_weight_config_set_updated_at BEFORE UPDATE ON place_weight_config
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
--> statement-breakpoint
CREATE TRIGGER place_weight_config_refresh AFTER UPDATE ON place_weight_config
  FOR EACH STATEMENT EXECUTE FUNCTION place_weight_config_refresh();
--> statement-breakpoint

-- Первичный расчёт
SELECT refresh_all_place_weights();
