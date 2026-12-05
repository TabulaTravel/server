-- Триггеры и функции. Только то, что не должно расходиться: счётчики, updated_at, путь области, регион места,
-- старые адреса. Бизнес-формулы (ценность места, рекомендации) — в коде, не здесь.

-- updated_at при любой правке строки
CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END $$;
--> statement-breakpoint
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['areas', 'tags', 'users', 'ratings', 'collections', 'collection_groups', 'place_candidates'] LOOP
    EXECUTE format('CREATE TRIGGER %I BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION set_updated_at()', t || '_set_updated_at', t);
  END LOOP;
END $$;
--> statement-breakpoint

-- updated_at места меняется только при правке содержимого: новая оценка или пересчёт ценности — не правка
-- (по updated_at строится lastmod в sitemap). category_group — генерируемый, в BEFORE-триггере он ещё пуст
CREATE FUNCTION places_set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ignored text[] := ARRAY['rating_count', 'rating_sum', 'weight', 'updated_at', 'category_group', 'version'];
BEGIN
  IF (to_jsonb(NEW) - ignored) IS DISTINCT FROM (to_jsonb(OLD) - ignored) THEN
    NEW.updated_at := now();
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER places_set_updated_at BEFORE UPDATE ON places FOR EACH ROW EXECUTE FUNCTION places_set_updated_at();
--> statement-breakpoint

-- Счётчики оценок места и пользователя в той же транзакции, что и оценка
CREATE FUNCTION ratings_aggregate() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.user_id = OLD.user_id AND NEW.place_id = OLD.place_id THEN
    IF NEW.score <> OLD.score THEN
      UPDATE places SET rating_sum = rating_sum + NEW.score - OLD.score WHERE id = NEW.place_id;
      UPDATE users SET rating_sum = rating_sum + NEW.score - OLD.score,
                       rating_sumsq = rating_sumsq + NEW.score * NEW.score - OLD.score * OLD.score
        WHERE id = NEW.user_id;
    END IF;
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    UPDATE places SET rating_count = rating_count - 1, rating_sum = rating_sum - OLD.score WHERE id = OLD.place_id;
    UPDATE users SET rating_count = rating_count - 1, rating_sum = rating_sum - OLD.score,
                     rating_sumsq = rating_sumsq - OLD.score * OLD.score
      WHERE id = OLD.user_id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    UPDATE places SET rating_count = rating_count + 1, rating_sum = rating_sum + NEW.score WHERE id = NEW.place_id;
    UPDATE users SET rating_count = rating_count + 1, rating_sum = rating_sum + NEW.score,
                     rating_sumsq = rating_sumsq + NEW.score * NEW.score
      WHERE id = NEW.user_id;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER ratings_aggregate AFTER INSERT OR UPDATE OR DELETE ON ratings
  FOR EACH ROW EXECUTE FUNCTION ratings_aggregate();
--> statement-breakpoint

-- Путь области от страны: 'il/haifa'. Фильтр «всё в регионе» — path = 'il/haifa' or path like 'il/haifa/%'
CREATE FUNCTION areas_set_path() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_path text;
BEGIN
  IF NEW.parent_id IS NULL THEN
    NEW.path := NEW.slug;
    RETURN NEW;
  END IF;
  SELECT path INTO parent_path FROM areas WHERE id = NEW.parent_id;
  IF TG_OP = 'UPDATE' AND (parent_path = OLD.path OR parent_path LIKE OLD.path || '/%') THEN
    RAISE EXCEPTION 'Область % не может лежать внутри самой себя', NEW.slug;
  END IF;
  NEW.path := parent_path || '/' || NEW.slug;
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER areas_set_path BEFORE INSERT OR UPDATE OF slug, parent_id ON areas
  FOR EACH ROW EXECUTE FUNCTION areas_set_path();
--> statement-breakpoint
-- Сменился путь — пересчитать пути дочерних областей (их триггер сработает на parent_id)
CREATE FUNCTION areas_cascade_path() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE areas SET parent_id = parent_id WHERE parent_id = NEW.id;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER areas_cascade_path AFTER UPDATE OF path ON areas
  FOR EACH ROW WHEN (OLD.path IS DISTINCT FROM NEW.path) EXECUTE FUNCTION areas_cascade_path();
--> statement-breakpoint

-- Самая мелкая область, в которую попала точка. Не попала никуда (точка в море у берега) —
-- ближайший регион в пределах 10 км; дальше — null, это видно в отчёте переноса
CREATE FUNCTION area_for_point(p geography) RETURNS bigint LANGUAGE sql STABLE AS $$
  SELECT coalesce(
    (SELECT a.id FROM areas a
      WHERE a.boundary IS NOT NULL AND ST_Covers(a.boundary, p)
      ORDER BY length(a.path) - length(replace(a.path, '/', '')) DESC
      LIMIT 1),
    (SELECT a.id FROM areas a
      WHERE a.kind = 'region' AND a.boundary IS NOT NULL AND ST_DWithin(a.boundary, p, 10000)
      ORDER BY ST_Distance(a.boundary, p)
      LIMIT 1)
  )
$$;
--> statement-breakpoint
-- area_id руками не пишется: при любой попытке пересчитывается из точки
CREATE FUNCTION places_set_area() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.area_id := area_for_point(NEW.location);
  RETURN NEW;
END $$;
--> statement-breakpoint
CREATE TRIGGER places_set_area BEFORE INSERT OR UPDATE OF location, area_id ON places
  FOR EACH ROW EXECUTE FUNCTION places_set_area();
--> statement-breakpoint
-- Новая область или правка границ — пересчитать места внутри и рядом, и те, что были в ней
CREATE FUNCTION areas_reassign_places() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE places SET location = location
    WHERE area_id = NEW.id
       OR (NEW.boundary IS NOT NULL AND ST_DWithin(NEW.boundary, location, 10000));
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER areas_reassign_places AFTER INSERT OR UPDATE OF boundary ON areas
  FOR EACH ROW EXECUTE FUNCTION areas_reassign_places();
--> statement-breakpoint

-- Старые адреса: при смене slug старый ведёт на место (301). Адрес, занятый заново, из истории уходит
CREATE FUNCTION places_slug_history() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    INSERT INTO place_slug_history (old_slug, place_id) VALUES (OLD.slug, NEW.id)
      ON CONFLICT (old_slug) DO UPDATE SET place_id = EXCLUDED.place_id, created_at = now();
  END IF;
  DELETE FROM place_slug_history WHERE old_slug = NEW.slug;
  RETURN NULL;
END $$;
--> statement-breakpoint
CREATE TRIGGER places_slug_history_insert AFTER INSERT ON places
  FOR EACH ROW EXECUTE FUNCTION places_slug_history();
--> statement-breakpoint
CREATE TRIGGER places_slug_history_update AFTER UPDATE OF slug ON places
  FOR EACH ROW WHEN (OLD.slug IS DISTINCT FROM NEW.slug) EXECUTE FUNCTION places_slug_history();
