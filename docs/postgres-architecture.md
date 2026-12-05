# Переезд на PostgreSQL: архитектура данных

Статус (2026-12-05): **прод работает на PostgreSQL.** Шаги 2–4 и 6 сделаны: схема, перенос настоящей выгрузки,
сервисы бэкенда на SQL без Redis, переключение (мерж `postgres-schema` 2026-12-05, кэш страниц Next сброшен).
Нагрузочный тест пройден, Redis удалён. Осталось: пайплайн на новую базу (шаг 5, data-pipeline#41).
SQL ниже — суть; точная схема — в коде, отличия от текста отмечены в разделе 9.

Принцип: в новую базу переносим данные, а не недостатки старой схемы. Всё, что сейчас лечится
кодом при чтении (два формата координат, `parameters` вместо `tags`, расхождение счётчиков оценок,
`free` и как тег, и как цена), чиним один раз скриптом переноса и закрываем ограничениями в схеме.

Учтены планы из `product-design`: роли, маршруты гидов, модерация пользовательского контента,
планировщик, прогресс разведки, несколько городов и стран.

## 1. Что сейчас лежит в Firestore (прод, 2026-12-04)

| Коллекция | Документов | Что не так |
| --- | --- | --- |
| `places` | 593 | см. ниже |
| `Users` | 21 | в документе пользователя лежат его оценки (`ratings[]`) и вишлист; `role` расходится с custom claim; `plans` — старое поле, не используется (поездки живут в браузере и в ссылке) |
| `collections` | 10 | `placeIds[]` без порядка и проверки; редакционные и пользовательские коллекции в одной куче; id то slug (`beaches`), то случайный |
| `collectionGroups` | 2 | `collectionIds[]` без проверки |
| `placeCandidates` | 3140 | рабочие данные пайплайна, этапы в `stages` |
| `placesModeration` | 17 | старая коллекция, в коде не используется — не переносим |

Места (`places`):

- **Теги.** 589 мест с массивом `tags`, `parameters` уже нет нигде, у 4 мест тегов нет совсем. Но в одном
  массиве смешаны разные вещи: тип места (`beach`, `hiking`, `historical`, `nationalPark`, `camping`, `view`),
  удобства (`parking`, `toilets`, `drinkingWater`, `wifi`, `cafe`, `grill`), доступность (`accessible`, `pets`,
  `kidsFriendly`, `transport`), статус (`unesco`), цена (`free`). Религии — отдельный массив.
  Категорию точки на карте фронт вычисляет из тегов по своему порядку приоритета.
- **Месяцы.** `favoriteMonths` — объект из 12 булевых `{January: true, ...}` у всех мест.
- **Цена.** 490 мест без цены (`null`), 27 с `{adult: null, child: null}`, 5 со строками вместо чисел,
  19 с `student`/`senior`. Фильтр «бесплатно» считает `adult === null` бесплатным, хотя это «неизвестно».
  При этом есть ещё тег `free` (110 мест).
- **Часы работы.** 103 места: `{summer, winter, notes}`, внутри `weekdaysAndSaturday` и `fridayAndHolidaysEve`
  с `open`/`close` строками. Привязано к израильской неделе.
- **Координаты.** Сейчас у всех `[lat, lng]`, но код до сих пор угадывает порядок.
- **Оценки.** `ratingsCount` у 103 мест, `ratingsSum` у 102 — счётчики уже разошлись. Пересчитываем из самих оценок.
- **Тексты.** Название, краткое и полное описание — объекты на 10 языков.
- **Фото.** 1180 с автором и лицензией, 171 старое без них. Поле `photoName` = название места, не нужно.
- **Прочее.** `minVisitTime = 0` у одного места, `googleMapsLink` строится из названия, `number` выдаётся
  вне транзакции, `updatedAt` не пишется, slug не хранится и считается при каждом чтении.

Оценки: 353 оценки от 7 пользователей, шкала 1–10, целые.

## 2. Решения, которые определяют схему

1. **Роль хранится в базе, а не в custom claim.** Firebase Auth остаётся для входа (решено): по токену знаем `uid`.
   Роли, бан и прочее читаем из базы на каждом запросе (поиск по первичному ключу, доли миллисекунды).
   Снятие роли и бан действуют сразу, а не через час (закрывает server #49). `set-admin-claim.js` больше не нужен.
2. **Ролей у человека может быть несколько**, они не вложены друг в друга: `guide` делает маршруты,
   `moderator` проверяет контент и банит, `admin` может всё. Гид не обязательно модератор, модератор не обязательно гид.
   Базовые возможности (оценки, избранное, предложить место) есть у любого вошедшего — отдельной роли `user` нет.
   Гость — запрос без токена, строки в `users` у него нет. Роли раздаёт только админ.
3. **Один жизненный цикл для всего, что создают люди** (места от сообщества, маршруты гидов, правки):
   `draft → pending → published | rejected`, отдельно `hidden` (бан автора, снятие с публикации).
   Решения модераторов пишутся в журнал. Места из пайплайна и от админа публикуются сразу.
4. **Тексты на разных языках — в отдельных таблицах переводов**, а не объектами в строке:
   новый язык не меняет схему, легко отдать один язык, видно, каких переводов не хватает, по ним строится поиск.
5. **Теги — справочник с группами.** Тип места, удобства, доступность, религия, статус — разные группы одного
   справочника. Главная категория места (цвет и иконка на карте) — отдельное поле, его ставит человек или пайплайн,
   а не вычисляет фронт. Цена и «бесплатно» уходят из тегов в поля цены.
6. **Оценка и «был здесь» — разные сущности.** Оценка — мнение. Посещение — факт (оценил, отметил вручную,
   позже — открыл карточку рядом по геолокации, как в М2). Фильтр «где я ещё не был» и прогресс разведки
   работают по посещениям. Поставить оценку = автоматически отметить посещение.
7. **Счётчики оценок места обновляет база** триггером в той же транзакции, что и оценку.
   Разойтись, как сейчас, они не могут.
8. **География: PostGIS.** Точка места — `geography(Point)`. Поиск «рядом», маршруты, районы и проценты
   разведки (М1, М5) без самописного гаверсинуса. Регион — ссылка на иерархию стран, регионов и городов,
   а не строка `'Northern Israel'`.
9. **Redis убираем.** Списки строятся запросом к базе (места — тысячи, а не миллионы), страницы кэширует Next.
   Лимит частоты — в памяти процесса, пока экземпляр один. Снимка мест в памяти нет и не нужен: нагрузочный тест
   2026-12-05 на проде без кэша дал тот же потолок, что 2026-11-12 со снимком (карта 440 запросов/с, список 270,
   поиск 190, карточка 670; `tools/loadtest/RESULTS.md`). Вернуться к снимку со сбросом по `LISTEN/NOTIFY`, если трафик
   подойдёт к сотням запросов в секунду. Redis удалён с Railway 2026-12-05.
10. **Доступ к базе: Drizzle ORM** — типы TypeScript из схемы, миграции через `drizzle-kit`, zod-схемы из таблиц
    (`drizzle-zod`) — заодно закрывает server #24 «схемы zod как модели».

## 3. Таблицы

### 3.0 Зачем каждая таблица

| Таблица | Что хранит | Зачем отдельно |
| --- | --- | --- |
| `users` | профиль, статус (активен или забанен), счётчики оценок | бан — в базе, а не в claim Firebase: действует сразу |
| `user_roles` | роли пользователя: гид, модератор, админ — сколько угодно | ролей несколько, видно, кто и когда выдал |
| `subscriptions` | премиум: с какого по какое, выдан вручную или куплен | флаг `premiumStatus` не скажет, когда премиум кончается и откуда он |
| `user_bans` | история банов: причина, кто, когда, обжалование | бан бывает не один раз; обжалование надо рассмотреть и вернуть скрытое |
| `audit_log` | кто из модераторов и админов что изменил | несколько админов и модераторов: разбор ошибок и споров |
| `user_interests` | интересы с онбординга (теги) | М3 и рекомендации для новых пользователей без оценок |
| `locales` | список языков сайта | проверка, что перевод на существующем языке; какие обязательны |
| `areas` + `area_translations` | страны, регионы, города, районы с границами | вместо строки `'Northern Israel'`; несколько стран; процент разведки по районам |
| `tag_groups` | группы тегов: тип, удобства, доступность, религия, статус | фильтры и карточка показывают группы по-разному |
| `tags` + `tag_translations` | справочник тегов: подписи на 10 языках, иконка, цвет, подсказка для ИИ | новый тег добавляет админ без кода и деплоя; категории карты и фильтры из базы |
| `places` | место: статус, происхождение, точка, категория, месяцы, цена да/нет, контакты, счётчики оценок, вес | ядро; только то, что у места одно |
| `place_translations` | название и тексты на каждом языке | новый язык без смены схемы; поиск; видно, чего не хватает |
| `place_tags` | теги места | фильтр «пляж и парковка» — индекс, а не перебор массивов |
| `place_prices` | цена для взрослых, детей, студентов, пенсионеров, валюта | цен бывает от 0 до 4; валюта для других стран |
| `place_hours` + `place_hours_notes` | часы работы по сезонам и дням | фильтр «открыто сейчас» (server #52) запросом |
| `place_slug_history` | старые адреса страниц | при переименовании старые ссылки из поиска ведут на новую страницу |
| `place_checks` | история ИИ-ревью: когда, какие источники, что изменилось | снимки для сравнения; правки идут через `revisions` (data-pipeline #40) |
| `media` | фото и аудио: ссылка, автор, лицензия, кто загрузил | одно хранилище для мест, маршрутов, точек маршрутов; атрибуция в одном месте |
| `place_media` | какие фото у места и в каком порядке | одно фото может быть у места и в маршруте |
| `ratings` | оценка 1–10 от пользователя месту | сейчас лежит внутри профиля; отдельно — агрегаты, профиль, рекомендации запросом |
| `place_visits` | «был здесь»: из оценки, вручную, по геолокации | фильтр «где не был», прогресс разведки; был ≠ оценил |
| `favorites` | избранное (бывший вишлист) | избранное ≠ оценка ≠ посещение |
| `collections` + переводы | редакционные подборки и личные списки | разделить редакционные и пользовательские (server #27) |
| `collection_places` | места в коллекции по порядку | сейчас массив id без порядка и проверки |
| `collection_groups` + переводы + `collection_group_items` | блоки коллекций на главной | то же |
| `revisions` | предложенная правка опубликованного места или маршрута | до одобрения на сайте остаётся прежняя версия |
| `place_candidates` | рабочие данные пайплайна | этапы пайплайна меняются часто — `jsonb`, а не схема |
| `user_similarity` | похожесть пар пользователей («соулмейты») | считать дорого — храним и пересчитываем, когда устарело |
| `recommendation_events` | что показали в рекомендациях, что открыли, что скрыли | оценить качество и сравнить алгоритмы |
| `routes`, `route_stops`, переводы, медиа, `route_runs`, `route_purchase_clicks` | маршруты гидов, их точки, прохождения | М8; создаём вместе с фичей |
| `trips`, `trip_items` | поездки по дням | М7; создаём вместе с фичей |

### Как таблицы связаны

```mermaid
erDiagram
    users ||--o{ user_roles : "роли"
    users ||--o{ ratings : "ставит"
    users ||--o{ place_visits : "был"
    users ||--o{ favorites : "сохранил"
    users ||--o{ user_interests : "интересы"
    users ||--o{ user_similarity : "соулмейты"
    users ||--o{ revisions : "предлагает правки"
    users ||--o{ routes : "гид создаёт"

    places ||--o{ place_translations : "тексты по языкам"
    places ||--o{ place_tags : ""
    tags ||--o{ place_tags : ""
    tags ||--o{ user_interests : ""
    tag_groups ||--o{ tags : ""
    places ||--o{ place_prices : ""
    places ||--o{ place_hours : ""
    places ||--o{ place_media : ""
    media ||--o{ place_media : ""
    areas ||--o{ places : "регион по координатам"
    areas ||--o{ areas : "страна > регион > город"

    places ||--o{ ratings : ""
    places ||--o{ place_visits : ""
    places ||--o{ favorites : ""
    places ||--o{ collection_places : ""
    collections ||--o{ collection_places : ""
    places ||--o{ route_stops : "точка маршрута"
    routes ||--o{ route_stops : ""
    place_candidates |o--o| places : "публикуется в"
```

Центр — `users` и `places`. Всё, что пользователь делает с местом (оценка, посещение, избранное, комментарий
в будущем), — отдельная таблица-связка «пользователь × место». Всё, чего у места много (переводы, теги, фото, цены),
— отдельная таблица «место × что-то». Новая фича добавляет новую связку, не трогая существующие.

Ниже — суть, не финальный SQL. `id uuid` по умолчанию `gen_random_uuid()`, у всех таблиц с правками есть
`created_at` и `updated_at` (ставит триггер).

### 3.1 Пользователи и роли

```sql
create type user_role   as enum ('guide', 'moderator', 'admin');
create type user_status as enum ('active', 'banned', 'deleted');   -- deleted: аккаунт удалён, см. 5b

users (
  id                 uuid primary key,
  firebase_uid       text unique,              -- связь с Firebase Auth; null у удалённых
  email              text,                     -- только из токена, обновляется при входе; null у удалённых
  email_verified     boolean not null,
  first_name         text, last_name text,
  avatar_url         text,
  locale             text not null default 'en' references locales(code),
  color_theme        text not null default 'light' check (color_theme in ('light','dark')),
  status             user_status not null default 'active',
  guide_terms_accepted_at timestamptz,         -- гид принял правила платформы (роль выдаёт админ)
  rating_count int not null default 0,         -- ведёт триггер по ratings: средняя и разброс
  rating_sum   int not null default 0,         -- оценок пользователя без пересчёта
  rating_sumsq int not null default 0,         -- сумма квадратов → стандартное отклонение
  created_at, updated_at, last_seen_at
)

user_roles (
  user_id uuid references users, role user_role,
  granted_by uuid references users, granted_at timestamptz,
  primary key (user_id, role)
)

user_interests (user_id, tag_key references tags, primary key (user_id, tag_key))   -- онбординг М3

subscriptions (        -- премиум; как он будет работать, пока не решено
  id, user_id references users,
  plan text not null,                  -- 'premium'; позже — тарифы
  source text check (source in ('manual','store','web')),   -- выдан вручную или куплен
  starts_at timestamptz not null, ends_at timestamptz,      -- null — бессрочно
  created_at
)
-- «премиум сейчас» = есть строка с starts_at <= now() < coalesce(ends_at, 'infinity')

user_bans (            -- история банов и обжалований
  id, user_id, reason text not null, banned_by uuid references users,
  created_at, lifted_at, lifted_by,
  appeal_text text, appeal_at timestamptz,
  appeal_status text check (appeal_status in ('pending','approved','rejected')),
  appeal_reviewed_by uuid, appeal_reviewed_at timestamptz
)

audit_log (            -- кто из модераторов и админов что сделал
  id bigint identity, actor_id uuid references users,
  action text,         -- 'place.update', 'route.approve', 'user.ban', 'user.role' ...
  entity_type text, entity_id text,
  details jsonb,       -- что изменилось
  created_at
)
```

Профиль создаётся при первом запросе с валидным токеном: `insert ... on conflict (firebase_uid) do nothing`.
Отдельный `POST /register` и гонка «прочитал, потом записал» уходят.

Права — объединение прав всех ролей человека. В коде — таблица «право → роли» и проверка
`requirePermission('place.delete')`, а не сравнение ролей по месту в лестнице:

| Право | Гость | Вошёл (без ролей) | guide | moderator | admin |
| --- | --- | --- | --- | --- | --- |
| Карта, места, опубликованные маршруты | ✓ | ✓ | ✓ | ✓ | ✓ |
| Оценки, «был здесь», избранное, поездки | — | ✓ | ✓ | ✓ | ✓ |
| Предложить место, факт, фото (на модерацию) | — | ✓ | ✓ | сразу | сразу |
| Создать маршрут (на модерацию) | — | — | ✓ | — | сразу |
| Очередь модерации: одобрить, отклонить с причиной | — | — | — | ✓ | ✓ |
| Добавлять, править, удалять любые места | — | — | — | ✓ | ✓ |
| Править и скрывать любые маршруты | — | — | — | ✓ | ✓ |
| Бан и обжалования обычных пользователей | — | — | — | ✓ | ✓ |
| Бан модераторов и админов | — | — | — | — | ✓ |
| Выдавать и снимать роли, пайплайн и публикация кандидатов | — | — | — | — | ✓ |

Правила на стыке ролей:

- Модератор не одобряет свой контент: если он ещё и гид, его маршрут проверяет другой модератор или админ.
- Модератор не банит модераторов и админов и не снимает чужие роли.
- Снятие роли гида не удаляет его маршруты: опубликованные остаются, новые он создать не может.

### 3.2 Справочники

```sql
locales (code text primary key, name text, is_required boolean)   -- en, ru, he, ar, es, pt, fr, de, it, am

areas (                -- иерархия: страна → регион → город → район
  id, parent_id references areas, kind text check (kind in ('country','region','city','district')),
  slug text unique, boundary geography(MultiPolygon) null,      -- границы нужны для процента разведки
  path text not null    -- цепочка slug от страны: 'il/haifa/haifa-city/carmel'; ставит триггер по parent_id
)
area_translations (area_id, locale, name, primary key (area_id, locale))
```

**Регион места вычисляется из координат, а не вводится руками.** При записи точки триггер находит самую мелкую
область, в которую она попала (`ST_Contains(boundary, location)`), и пишет её в `places.area_id`. Регион и страна —
её родители. Хранить результат стоит: границы меняются редко, а фильтр по региону и подписи на карточках нужны в каждом
списке — с сохранённым `area_id` это обычный индекс, без проверки точки на попадание в многоугольник на каждом запросе.
При правке границ области триггер пересчитывает места внутри неё.

**Фильтр «всё в регионе» — по `path`.** Место привязано к самой мелкой области: когда появятся районы, у места на
Кармеле будет `area_id` района, а не региона «Хайфа». Фильтр «Хайфа» = места, чья область лежит внутри
(`areas.path like 'il/haifa/%'` или равна `'il/haifa'`), — один индекс, без обхода дерева на каждом запросе.

Правила для границ:

- Области одного уровня не пересекаются: иначе «самая мелкая» выбирается случайно. Скрипт загрузки границ проверяет это.
- Прибрежные области заходят в море: пляж на линии берега не должен выпасть из всех областей.
- Точка не попала ни в одну область → ближайшая область того же уровня (`ST_DWithin`) и строка в отчёт.

Регионы Израиля (решено 2026-12-04, собраны скриптом `tools/areas`, 18 регионов):

- **Север, Центр, Иерусалим, Ашкелон — подокруга OSM** (admin_level 5): Голаны, Верхняя Галилея (Цфат), Кинерет,
  Западная Галилея (Акко), Изреэльская долина, Хайфа, Хадера, Шарон, Петах-Тиква, Тель-Авив, Рамла, Реховот,
  Иерусалим, Ашкелон.
- **Иудея и Самария** — OSM 1613659 ∪ 1803010, те же отношения, что в пайплайне (`territory.mjs`): граница одна везде.
  Она главнее всех и вычитается из остальных регионов. Поэтому северный берег Мёртвого моря (Калия, Кумран,
  Мар-Саба — 6 мест, сейчас подписаны «Dead Sea») становится Иудеей и Самарией.
- **Мёртвое море** — региональный совет Тамар. **Эйлат** — город Эйлат и совет Хевель-Эйлот.
  **Негев** — подокруг Беэр-Шева минус Мёртвое море и Эйлат.
- Над ними — группы для фильтра (`kind = 'zone'`, граница — объединение регионов), над группами — страна;
  под регионами позже — города и районы. Верхний уровень фильтра — 7 пунктов прямо под страной (решено 2026-12-04):

  | Пункт фильтра | Регионы | Мест сейчас |
  | --- | --- | --- |
  | Север | Голаны, Верхняя Галилея, Кинерет, Западная Галилея, Изреэльская долина | 217 |
  | Хайфа и Кармель | Хайфа, Хадера | 74 |
  | Центр | Шарон, Петах-Тиква, Тель-Авив, Рамла, Реховот | 98 |
  | Иерусалим | регион без группы | 81 |
  | Юг | Ашкелон, Негев, Эйлат | 94 |
  | Мёртвое море | регион без группы | 9 |
  | Иудея и Самария | регион без группы | 20 |

  Путь места: `il/north/golan`, `il/jerusalem`. Фильтр по пункту — по префиксу пути, одинаково для группы и региона.
- 6 мест северного берега Мёртвого моря (Калия, Неве-Мидбар, Кумран, «Минус 430», Мар-Саба, Евфимий) — в Иудее
  и Самарии (решено 2026-12-04).

Проверка на 593 местах прода: каждое попало ровно в один регион, регионы не пересекаются (`tools/areas/out/report.md`,
карта — `out/preview.html`). «Мёртвое море» как туристическое направление, включая северный берег, — это подборка
или отдельный вид области (`kind = 'destination'`), а не регион: регион показывает, где место на самом деле.

```sql

tag_groups (key text primary key, sort smallint)
  -- category, amenity, access, religion, designation, feature
tags (
  key text primary key,            -- 'beach', 'parking', 'jewish', 'unesco' ...
  group_key text references tag_groups,
  icon text,                       -- имя иконки react-icons из набора фронта; null → общая иконка (у 16 тегов иконок пока нет)
  color text,                      -- для категорий на карте
  sort smallint,
  is_active boolean not null default true,   -- выключенный тег не показывается и не ставится, но не теряется
  ai_hint text,                    -- когда ставить тег: подсказка для пайплайна и ИИ-ревью
  created_by uuid references users, created_at
)
tag_translations (tag_key, locale, label text not null, description text, primary key (tag_key, locale))
```

Теги целиком живут в базе: подписи на 10 языках, иконка, цвет, подсказка для пайплайна. Новый тег добавляет админ
в админке, без правки кода и деплоя (раздел 3.2.1). Фронт и пайплайн берут справочник из `GET /api/tags` —
он же закрывает server #53 «конфиг фильтров для UI».

#### 3.2.1 Как добавляется тег

Сейчас тег прописан в пяти местах: `messages/*.json` (10 языков), `ParametersWidget.tsx` (иконка),
`MapClient.tsx` (цвет категории), `prompts/tags.md` и `stage.mjs` пайплайна. Забыл одно — тег без подписи или
пайплайн его не ставит.

Станет:

1. Админ в админке: ключ, группа, подпись на английском, иконка из списка, цвет (для категории), подсказка
   «когда ставить». Переводы на остальные 9 языков — ИИ-черновиком, как у мест, админ правит.
2. Тег сразу виден в фильтрах, карточках, легенде карты, админке мест — всё строится из справочника.
3. Пайплайн читает справочник с подсказками: новые места получают тег сами.
4. Старые места: прогон по справочнику (скилл пайплайна) предлагает, у каких мест поставить новый тег, —
   правками в очередь модерации, модератор принимает пачкой.

Удалить тег нельзя, только выключить (`is_active = false`): он пропадает из фильтров и карточек, у мест остаётся,
включить обратно можно. Слить два тега (`photoSpot` и `view`) — одна транзакция: перенести `place_tags`, выключить старый.
Иконки: код иконок живёт во фронте, админ выбирает из готового набора (несколько десятков); новая иконка — правка кода.

Распределение текущих тегов по группам:

| Группа | Теги |
| --- | --- |
| `category` (тип места, одна главная) | `beach`, `hiking`, `historical`, `nationalPark`, `camping`, `view` |
| `amenity` (удобства) | `parking`, `toilets`, `drinkingWater`, `wifi`, `cafe`, `grill` |
| `access` (кому подходит, как добраться) | `accessible`, `kidsFriendly`, `pets`, `transport` |
| `religion` | `jewish`, `christian`, `muslim`, `druze`, `bahai`, `samaritan`, `circassian`, `armenian`, `bedouin`, `secular` |
| `designation` (статус) | `unesco` |
| `feature` (особенности) | `photoSpot`, `mushrooms` |
| — убираем | `free` → цена |

`nationalPark` — одновременно тип и статус. Решено 2026-12-04: остаётся категорией, как сейчас на карте
(для туриста «нацпарк» — это платный вход, удобства и часы работы, полезно видеть по цвету точки).

### 3.3 Места

```sql
create type content_status as enum ('draft', 'pending', 'published', 'rejected', 'hidden');
create type content_origin as enum ('team', 'import', 'guide', 'user');   -- теги происхождения из roles.md
create type admission      as enum ('free', 'paid', 'unknown');

places (
  id                text primary key,          -- текущие id сохраняем: они в ссылках, у кандидатов, в коллекциях
  number            integer generated always as identity unique,
  slug              text unique not null,      -- хранится, а не считается на каждом запросе
  status            content_status not null,
  origin            content_origin not null,
  author_id         uuid references users,     -- кто предложил (для user/guide)
  area_id           bigint references areas,   -- самая мелкая область, в которую попала точка; ставит триггер
  location          geography(Point) not null,
  category          text references tags,      -- главная категория: цвет и иконка на карте
  min_visit_minutes smallint check (min_visit_minutes > 0),
  best_months       smallint[] not null default '{}' check (best_months <@ '{1,2,3,4,5,6,7,8,9,10,11,12}'),
  admission         admission not null default 'unknown',
  phone text, email text, website text,
  google_maps_url   text,                      -- только если задан вручную, иначе строится в API
  closed_source     text, closed_checked_at date,  -- не пусто: «закрыто на неопределённый срок»
  ai_review         text not null default 'auto' check (ai_review in ('auto','skip')),
                                                 -- skip: проверять нечего (гора, дикий пляж) — data-pipeline #40
  ai_review_reason  text,
  last_checked_at   timestamptz,                 -- последняя проверка цен, часов, закрытия
  rating_count      integer not null default 0,    -- ведёт триггер по ratings
  rating_sum        integer not null default 0,
  tier              char(1) check (tier in ('S','M','L')),   -- значимость из этапа value пайплайна
  weight            real not null default 0,       -- вычисляемая ценность места (webclient #62, #59), см. раздел 5
  published_at, created_at, updated_at
)

place_translations (
  place_id, locale references locales,
  name text not null, short_description text not null, description text not null,
  is_machine boolean not null default true,   -- переведено пайплайном, человек не проверял
  content_hash text generated always as
    (md5(name || E'\n' || short_description || E'\n' || description)) stored,   -- хеш своего текста
  source_hash text,           -- content_hash английской строки, с которой сделан перевод; у 'en' — null
  primary key (place_id, locale)
)
-- перевод устарел: t.source_hash is distinct from en.content_hash

place_tags (place_id, tag_key references tags, primary key (place_id, tag_key))

place_prices (                -- только если admission = 'paid'
  place_id, audience text check (audience in ('adult','child','student','senior')),
  amount numeric(8,2) not null check (amount >= 0), currency char(3) not null default 'ILS',
  primary key (place_id, audience)
)

place_hours (                 -- часы работы
  place_id, season text check (season in ('all','summer','winter')),
  days smallint[] not null,   -- дни недели 0–6 (вс–сб)
  holiday_eve boolean not null default false,   -- строка для кануна праздника
  opens time not null, closes time not null
)
place_hours_notes (place_id, locale, note text, primary key (place_id, locale))

place_slug_history (old_slug text primary key, place_id)   -- старые адреса → 301 на новый

place_checks (                -- история ИИ-ревью (data-pipeline #40)
  id, place_id, checked_at,
  sources jsonb,              -- url, http-статус, хеш текста: с чем сравнивать в следующий раз
  result text check (result in ('unchanged','changed','failed')),
  revision_id references revisions null   -- предложенная правка, если что-то изменилось
)
```

Индексы: `gist (location)`, `(status, area_id)`, `(category)`, `place_tags (tag_key, place_id)`,
`gin (name gin_trgm_ops)` по `place_translations` для поиска по подстроке на всех языках.

**Устаревшие переводы.** Админ правит английский текст — у английской строки меняется `content_hash`, у остальных
языков `source_hash` остаётся прежним: перевод сделан со старой версии. Это видно одним запросом, без истории правок.
Перенос из Firestore ставит `source_hash` = хеш текущего английского текста (считаем переводы актуальными).
Что делать с устаревшим: есть ключ API LLM — скрипт переводит заново и обновляет `source_hash`; ключа нет — админка
показывает на других языках плашку «перевод устарел» (задача server #56). Так же устроены все таблицы `*_translations`
(теги, коллекции, области, маршруты): `content_hash` и `source_hash` у каждой.

### 3.4 Медиа (фото, позже аудио гидов)

```sql
media (
  id, kind text check (kind in ('photo','audio')),
  source_url text,                  -- откуда взято (Commons, israel-in-photos); сейчас по нему и показываем
  storage_key text unique,          -- путь в нашем блоб-хранилище; пусто, пока файл не перенесён (server #51)
  storage_status text not null default 'external'
    check (storage_status in ('external','copied','broken')),   -- broken: исходная ссылка умерла, копии нет
  mime text, size_bytes int, sha256 text,   -- заполняются при копировании; sha256 ловит дубли
  author text, license text, source_page text,
  uploaded_by uuid references users,   -- для загруженных пользователями и гидами
  width int, height int, duration_sec int,
  status content_status not null default 'published',
  created_at
)
place_media (place_id, media_id, position smallint, primary key (place_id, media_id))
```

Одна таблица медиа на места, маршруты и точки маршрутов: автор и лицензия хранятся один раз.

**Подготовка к блоб-хранилищу.** Сейчас все фото — внешние ссылки (`storage_status = 'external'`), API отдаёт
`source_url`. Перенос — отдельный скрипт: скачать, положить в хранилище, записать `storage_key`, размер, хеш,
`storage_status = 'copied'`. API отдаёт адрес из хранилища, если файл скопирован, иначе исходную ссылку — ни схема,
ни фронт при переносе не меняются. Фото и аудио, загруженные гидами и пользователями, сразу идут в хранилище.

### 3.5 Оценки, посещения, избранное

```sql
ratings (
  user_id, place_id,
  score smallint not null check (score between 1 and 10),
  created_at, updated_at,
  primary key (user_id, place_id)
)
-- индекс (place_id) для агрегатов; триггер after insert/update/delete пересчитывает places.rating_sum/count

place_visits (
  user_id, place_id,
  source text check (source in ('rating','manual','geo')),   -- geo — «изучил рядом» (М2, М5)
  visited_at timestamptz,
  primary key (user_id, place_id)
)

favorites (user_id, place_id, created_at, primary key (user_id, place_id))   -- бывший wishlist
```

### 3.6 Коллекции

```sql
collections (
  id, slug text unique,             -- текущие id (beaches, Hd4Pq…) становятся slug: ссылки не ломаются
  kind text check (kind in ('editorial','personal')),   -- редакционные на сайте и личные списки (server #27)
  status content_status not null,
  owner_id uuid references users,
  cover_media_id references media,
  created_at, updated_at
)
collection_translations (collection_id, locale, title, short_description, description)
collection_places (collection_id, place_id, position smallint, primary key (collection_id, place_id))

collection_groups (id, slug, status, position smallint, cover_media_id, ...)
collection_group_translations (group_id, locale, title, description)
collection_group_items (group_id, collection_id, position, primary key (group_id, collection_id))
```

### 3.7 Модерация и правки

Пользовательское место или маршрут — это строка со статусом `draft` или `pending`: её видит только автор и модераторы.
Правка уже опубликованного материала не трогает опубликованную версию до одобрения:

```sql
revisions (
  id, entity_type text check (entity_type in ('place','route')), entity_id text,
  author_id uuid references users,
  data jsonb not null,              -- предложенная версия целиком
  status text check (status in ('pending','approved','rejected')),
  reason text,                      -- причина отклонения, обязательна при rejected
  reviewed_by uuid, reviewed_at timestamptz,
  created_at
)
```

Одобрение применяет `data` к таблицам места или маршрута в одной транзакции и пишет `audit_log`.
Очередь модерации = `places`/`routes` со статусом `pending` + `revisions` со статусом `pending`.
Когда сущностей на модерации станет больше (комментарии, фото, события), — одна таблица-указатель
`moderation_queue (entity_type, entity_id, status, assigned_to, created_at)`: новая фича добавляет в неё строки,
а не дописывает себя в общий `union`, права и админку.

**Видимость и бан — заложено сейчас.**

- Бан не меняет `status` контента автора. Иначе после разбана не отличить скрытое баном от скрытого модератором.
  Скрытость по бану вычисляется при чтении: автор в статусе `banned`.
- Публичное чтение — только через представления: `public_places` = `status = 'published'` и автор не забанен
  (у мест от команды и пайплайна автора нет). Позже так же `public_routes`, `public_comments`. Сервисы сайта читают
  представления, админка — таблицы. Черновик не утечёт из-за забытого `where status = ...`.
- Сейчас пользовательского контента нет, представление `public_places` — по сути фильтр по статусу. Пользы от него
  уже сейчас: одно место, где задано «что видно на сайте».

### 3.8 Маршруты гидов (создаём, когда дойдём до М8; схема сейчас — чтобы роли и модерация её выдержали)

```sql
routes (
  id, slug unique, author_id uuid references users,
  status content_status, is_official boolean,   -- официальный = создан админом, «Проверено командой»
  area_id, price_amount numeric(8,2), price_currency char(3),
  duration_minutes smallint, distance_m integer,
  cover_media_id, published_at, created_at, updated_at
)
route_translations (route_id, locale, title, description)
route_stops (
  id, route_id, position smallint,
  place_id references places null,     -- точка на существующем месте
  location geography(Point) null,      -- или своя точка
  check (place_id is not null or location is not null),
  unique (route_id, position)
)
route_stop_translations (stop_id, locale, title, text, look_at text)   -- «куда посмотреть»
route_stop_media (stop_id, media_id, position)
route_runs (user_id, route_id, started_at, finished_at)                 -- прохождение
route_purchase_clicks (user_id, route_id, created_at)                   -- кнопка «Купить» для проверки Г7
```

### 3.9 Поездки (М7, позже)

Сейчас поездки живут в браузере и в ссылке, в базе их нет. Когда понадобятся аккаунтные поездки:
`trips (id, owner_id, title, starts_on, ends_on)`, `trip_items (trip_id, day smallint null, position, place_id | route_id, time)`;
`day = null` — список «Без дня». Создаём вместе с фичей.

### 3.10 Пайплайн

```sql
place_candidates (
  id text primary key, status text, kind text, tier text, batch text,
  source_key text, region text, location geography(Point),
  name jsonb, sources jsonb, stages jsonb,      -- этапы пайплайна как сейчас: структура живёт в пайплайне
  website text, wikidata text, closure jsonb,
  published_place_id text references places,
  created_at, updated_at
)
```

Это рабочая область пайплайна, а не продуктовая сущность: `jsonb` здесь оправдан. Публикация кандидата
раскладывает его по нормальным таблицам мест в одной транзакции.

Пайплайн будет переделан, чтобы работать не только на Mac разработчика, а где угодно через API LLM и Google Maps.
Поэтому в базу он ходит **через API бэкенда** (админский ключ), а не напрямую: прямого доступа к базе у пайплайна нет,
публикация кандидата — эндпоинт, а не скрипт с паролем от прода.

## 4. Как работают оценки

**Поставить или изменить.** `PUT /api/places/:id/rating {score}`:

```sql
insert into ratings (user_id, place_id, score) values ($1, $2, $3)
on conflict (user_id, place_id) do update set score = excluded.score, updated_at = now();
insert into place_visits (user_id, place_id, source, visited_at) values ($1, $2, 'rating', now())
on conflict do nothing;
```

Триггер в той же транзакции поправит `rating_sum`/`rating_count` у места. Несуществующее место — ошибка внешнего ключа → 404.
Сейчас это транзакция Firestore на 2 чтения и 2 записи плюс перезапись всего списка мест в Redis.

**Удалить.** `DELETE /api/places/:id/rating` — `delete from ratings`, триггер вычтет. Посещение остаётся.

**Мои оценки в профиле.** Сейчас фронт берёт массив оценок, потом грузит карточки мест пачками по 200 id.
Станет один запрос с пагинацией и сортировкой:

```sql
select p.id, p.slug, t.name, t.short_description, r.score, r.updated_at, <первое фото>
from ratings r join places p on p.id = r.place_id
join place_translations t on t.place_id = p.id and t.locale = $lang
where r.user_id = $me order by r.updated_at desc limit 20 offset $n;
```

`GET /api/me/ratings?page=&sort=recent|score`. Для отметок на карточках и карте —
`GET /api/me/ratings/ids` (только `place_id` и `score`, это лёгкий ответ).

**Оценка места на его странице.** `rating_count` и средняя из полей места. Своя оценка пользователя —
в ответе на место, если запрос с токеном.

**Фильтр и сортировка по оценке.**

- `minRating=7` → `where rating_count > 0 and rating_sum::numeric / rating_count >= 7`.
- «Лучшие» сейчас сортируют по простой средней: место с одной десяткой выше места с сотней девяток. Предлагаю
  взвешенную среднюю (байесовскую): `(rating_sum + C * m) / (rating_count + C)`, где `m` — средняя по всем местам,
  `C` — сколько оценок нужно, чтобы доверять месту (например, 5).
- «Популярные» — по `rating_count`.
- **«Где я ещё не был».** Сейчас фронт шлёт в URL id всех оценённых мест (`excludeIds`, сотни id).
  Станет `visited=false` с токеном → `where not exists (select 1 from place_visits v where v.user_id = $me and v.place_id = p.id)`.

## 5. Рекомендации

### Что запланировано и не сделано

- `RECOMMENDATIONS_ENGINE.md` и server #54: «соулмейты» — пользователи с похожими оценками, и места, которые они
  оценили высоко, а ты ещё нет. Похожесть = корреляция Пирсона × штраф за разницу средних × отсев тех, кто ставит
  всем одно и то же. Эндпоинты `/api/recommendations/soulmates` и `/api/recommendations/places`, кэш в Redis.
- Страница `/recommendations` на сайте — заглушка «в разработке». Кода движка нет.
- Рядом: интересы на онбординге (М3), вычисляемая ценность места (webclient #62), веса точек на карте (#59),
  сортировка по рейтингу (#53).

### Рекомендации — отдельный модуль

Алгоритм прорабатываем позже. Сейчас фиксируем только границу: модуль отвечает на запросы и не знает,
как устроены страницы.

- **На вход** читает: оценки (`ratings`), позже избранное, посещения и скрытые из рекомендаций; места (теги, точка,
  ценность, закрыто ли).
- **Отдаёт по запросу:** соулмейтов пользователя, прогноз его оценки месту, список рекомендованных мест.
- **Пишет только в свои таблицы** (`user_similarity`, `recommendation_events`, кэш результатов). Таблицы ядра
  (`places`, `ratings`, `users`) не меняет, кроме `places.weight`, если ценность места останется на нём.

Поэтому алгоритм можно переписать целиком или вынести в отдельный сервис, не трогая ни схему ядра, ни сайт.

### Проблема: данных нет

Оценки ставили 7 человек: четверо — по 55–100 мест, трое — по одной. На такой базе соулмейты ничего не найдут.
Поэтому рекомендации — слоями, и каждый следующий слой включается, когда для него хватает данных:

1. **Ценность места** (`places.weight`). Одно число из значимости по пайплайну (`tier`), нацпарка и UNESCO,
   взвешенной средней оценки и числа оценок, попадания в коллекции, полноты карточки (фото, текст). Это и
   «популярное» для гостя, и порядок списка, и вес точки на карте (#59, #62). Пересчитывается триггером при
   оценке и при правке места.
2. **По интересам и вкусу (контентные).** Теги из онбординга (`user_interests`) плюс теги мест, которые человек
   оценил высоко или добавил в избранное. Место получает балл за совпадение тегов × ценность. Работает с первого
   дня и для одного пользователя.
3. **Соулмейты (коллаборативные).** Включаются для пользователя, у которого есть хотя бы N похожих людей
   (`MIN_COMMON_PLACES = 3` общих мест и похожесть выше порога). До этого — слой 2.

Итог: балл места = смесь слоёв, доля соулмейтов растёт с числом найденных похожих людей. Исключаем места,
где человек уже был (`place_visits`), которые скрыл и которые закрыты.

### Соулмейты на SQL

В Postgres корреляцию считает встроенная `corr()`, кандидатов дают общие оценки — отдельный индекс не нужен:

```sql
with mine as (select place_id, score from ratings where user_id = $me)
select r.user_id,
       count(*)                 as common,
       corr(m.score, r.score)   as pearson
from ratings r
join mine m using (place_id)
where r.user_id <> $me
group by r.user_id
having count(*) >= 3;
```

Штраф за разницу средних и отсев по разбросу считаются из `users.rating_sum/rating_count/rating_sumsq`
без чтения всех оценок. Похожих людей кладём в `user_similarity (user_id, other_id, score, common, computed_at)`
и пересчитываем по требованию: когда пользователь открывает рекомендации, а его запись старше суток или после неё он
ставил оценки. Срок в сутки нужен потому, что похожесть — свойство пары: новые оценки соулмейта меняют её, хотя ты
ничего не делал. Ночной пересчёт для всех не нужен, пока пересчёт по требованию быстрее секунды; понадобится для
рассылок и push «новые места для тебя» — та же таблица и тот же запрос, только по расписанию.

Прогноз оценки места: средняя пользователя + взвешенное по похожести отклонение соулмейтов от их средних.
Это точнее, чем `Σ похожесть × оценка` из старого плана: тот завышает места, которые оценили многие, и не учитывает,
что один ставит всем восьмёрки, а другой — пятёрки.

### Приватность

Соулмейты видны открыто: имя, аватар, процент совпадения, число общих мест. Их оценки не показываем нигде.
Согласие быть видимым соулмейтом даётся при регистрации, в условиях пользования (server #54).
Удалённый пользователь (раздел 5b) соулмейтом не показывается, но его оценки продолжают работать в расчёте.

Чтобы оценки не угадывались по рекомендациям, место в рекомендациях не подписывается конкретным человеком
(«Анна поставила 10») — только «нравится людям с похожим вкусом», а балл места собирается из нескольких соулмейтов.
Список «общих мест» тоже без оценок: какие места оба оценили, но не как.

### Качество

`recommendation_events (user_id, place_id, algorithm, action: shown|opened|dismissed|visited, created_at)`.
По ним видно, работает ли слой соулмейтов лучше контентного, и можно сравнивать версии алгоритма (A/B).
«Скрыть» из рекомендаций тоже пишется сюда и исключает место.

## 5a. Как схема расширяется

Новая фича — новые таблицы со ссылками на существующие (`users`, `places`, `routes`). Старые таблицы не меняются,
модерация, баны и журнал работают для новых сущностей так же.

- **Комментарии к местам:** `comments (id, place_id | route_id, author_id, parent_id — ответ, body, status, created_at)`.
  `status` — тот же `content_status`: бан автора скрывает его комментарии, модератор удаляет. Лайки —
  `comment_reactions (comment_id, user_id, kind)`.
- **Личные сообщения:** `conversations`, `conversation_members (conversation_id, user_id, last_read_at)`,
  `messages (id, conversation_id, sender_id, body, created_at)`. Хранение — обычные таблицы; доставка в реальном
  времени — отдельный вопрос (WebSocket и push), база её не решает. Сообщений больше всего — при росте их таблицу
  делят по месяцам (partitioning).
- **События у места:** `events (id, place_id | location, organizer_id, starts_at, ends_at, status)`,
  `event_translations`, `event_attendees (event_id, user_id)`. «События рядом в эти выходные» — индекс по точке
  (PostGIS) плюс индекс по времени.

Объёмы: один Postgres спокойно держит миллионы пользователей и сотни миллионов строк оценок, посещений и сообщений.
Дальше по мере роста: реплики для чтения, разбиение больших таблиц, кэш горячих ответов, вынос поиска в
Meilisearch (server #34). До этого далеко.

## 5b. Удаление аккаунта (делаем позже, server #39; схема готова сейчас)

Строка в `users` не удаляется, а становится «пустой»: `status = 'deleted'`, `firebase_uid`, почта, имя и аватар
стираются (поэтому эти поля допускают `null` — `firebase_uid unique`, но не `not null`). Аккаунт в Firebase Auth
удаляется. Отсюда:

- **Оценки не удаляются никогда, в любом варианте — только обезличиваются**: строки в `ratings` ссылаются на ту же пустую строку `users`. Счётчики мест не
  пересчитываются, средние не скачут.
- **Рекомендации:** для движка это обычный пользователь с набором оценок. Он помогает находить места другим, но
  соулмейтом не показывается (нет имени и согласия), и рекомендации для него не считаются. Его строки в
  `user_similarity` как владельца удаляются.
- **Удаляется сразу:** избранное, посещения, интересы, роли, подписки.
- **Маршруты, комментарии, загруженные фото — выбор пользователя при удалении:**
  - «Удалить всё» — удаляем по-настоящему (строки и файлы в хранилище), а не обезличиваем. Чужие ссылки на удалённое
    (пункт чужой поездки на маршрут, ответ на комментарий) не ломаются: ссылка становится `null`, на сайте — «удалено».
  - «Оставить» — контент остаётся с подписью «удалённый пользователь».
- **Журнал действий** (`audit_log`) не трогаем: `actor_id` указывает на пустую строку.

Правило для внешних ключей на `users`: `on delete restrict` везде — строку пользователя не удаляет никто, удаление
аккаунта — это функция, которая делает шаги выше в одной транзакции.

## 6. Перенос: что во что превращается

| Было | Станет |
| --- | --- |
| `places.tags[]` | `place_tags` по справочнику; `free` → `admission = 'free'` |
| — | `places.category`: первый подходящий тег по нынешнему порядку карты (camping, nationalPark, beach, historical, hiking, view), иначе `null` («другое»); дальше правится руками |
| `places.religions[]` | `place_tags` с группой `religion` |
| `favoriteMonths {January: true…}` | `best_months smallint[]` |
| `ticketPrice` | `admission` + `place_prices`; строки → числа; `{adult: null}` и `null` → `unknown`, если нет тега `free` |
| `schedule {summer, winter, notes}` | `place_hours` (вс–чт + сб → `days {0,1,2,3,4,6}`, пятница и канун праздника → `days {5}, holiday_eve`) и `place_hours_notes` |
| `coordinates [lat, lng]` | `location` (с проверкой, что точка в границах страны) |
| `region 'Northern Israel'` | не переносим: `area_id` считается из координат по границам; строку используем только для сверки, что границы нарисованы верно |
| `placeName/shortDescription/extendedDescription {10 языков}` | `place_translations` |
| `photos[]` | `media` + `place_media`; `photoName` не переносим |
| `contact {phone, email, website}` | столбцы места |
| `closure {source, checkedAt}` | `closed_source`, `closed_checked_at` |
| `averageRating/ratingsSum/ratingsCount` | **не переносим**: пересчитываются из `ratings` |
| `placeCandidates.tier` у опубликованных | `places.tier`; у ~100 старых мест tier нет — `null`, проставить руками или прогоном этапа value |
| `minVisitTime = 0` | `null` (неизвестно) |
| — | `ai_review`: `skip` у мест без сайта, цены и часов с категорией `view`/`hiking` или пляж без удобств; остальным `auto` |
| `Users.ratings[]` | `ratings` + `place_visits (source = 'rating')` |
| `Users.wishlist[]` | `favorites` (id несуществующих мест отбрасываем) |
| `Users.role` / custom claim | `user_roles`: `admin` у тех, у кого custom claim `role = admin` (сейчас он главный); поле документа игнорируем |
| `premiumStatus = true` (2 пользователя) | `subscriptions`: `plan = 'premium'`, `source = 'manual'`, бессрочно |
| `Users.plans` | не переносим |
| `collections.placeIds[]` | `collection_places` с порядком; `isPublic` → `status`; все текущие — `editorial` |
| `collectionGroups.collectionIds[]` | `collection_group_items` |
| `placeCandidates` | `place_candidates` как есть |
| `placesModeration` | не переносим |

Скрипт переноса проверяет каждое место: все 10 переводов, точка в границах, категория и теги из справочника.
Ошибки — в отчёт, а не молча. Переносим несколько раз на копию, пока отчёт не станет пустым.

## 7. API на время переезда

Чтобы переезд не ломал сайт в день переключения, публичные ответы API сначала отдают **прежний формат**
(`coordinates [lat, lng]`, `tags[]`, `religions[]`, `ticketPrice`, `favoriteMonths`, `placeName {..}`),
собирая его из новых таблиц. В базе прежнего формата нет — только в ответе.

Сделано так (шаг 4): **все** эндпоинты отвечают в прежнем формате, фронт менять не нужно. Код сборки и разбора
прежнего формата — `src/db/legacy` (`read.ts` — место из таблиц, `write.ts` — правка из админки в таблицы, те же
правила, что у переноса). Отличия, которые видны снаружи:

- роль `admin` — из `user_roles`, а не из claim токена; бан (`users.status = 'banned'`) — 403 на всё, что требует входа.
  Профиль и роль держатся в памяти процесса 30 с; `POST /api/users/register` по-прежнему создаёт строку пользователя;
- `DELETE /api/places/:id` скрывает место (`status = 'hidden'`), а не удаляет: оценки остаются для рекомендаций;
- регион в ответе и фильтре `region=` — по новым границам (46 мест сменили регион; 6 у Мёртвого моря — Иудея и Самария);
  `region=` принимает и slug области (`north`, `golan`);
- `free=true` — только `admission = 'free'`; пустая цена больше не считается бесплатной (112 → 110 мест);
- `search=` находит ещё и по названию области на любом языке (`иерусалим`: 58 → 84);
- повтор одной ссылки в фото места убран; `googleMapsLink` без своей ссылки — поиск по названию на иврите
  (у точек OSM — по координатам), как в пайплайне;
- `DELETE /api/places/cache` и `POST /api/admin/cache/clear` ничего не делают: кэшей нет.

Сверено с продом по 27 запросам (списки, фильтры, карта, slug, коллекции): остальное совпадает, включая порядок.
Новый формат ответов (категория, группы тегов, цены по категориям, часы, роли списком, `visited=false`) вводим
вместе с фронтом отдельными шагами.

## 8. Порядок работ

1. Утвердить этот документ.
2. ~~Drizzle, схема и миграции, справочники: локали, теги, регионы Израиля~~ — сделано локально 2026-12-04.
   Postgres с PostGIS на Railway — к шагу 4.
3. Скрипт переноса из Firestore → отчёт → правим данные → повторяем на копии. Скрипты готовы (2026-12-04):
   `npm run db:export` — Firestore и Firebase Auth в `db/import/firestore-ДАТА.json` (только чтение, около 4 тыс.
   чтений; файл с личными данными в `.gitignore`); `npm run db:import -- <файл> [--dry-run]` — загрузка одной
   транзакцией и отчёт `report-….md`: ошибки переноса отдельно, качество данных (нет фото, нет тегов) отдельно.
   Настоящая выгрузка 2026-12-05 загружена в Postgres на Railway (6 мин через TCP proxy): 593 места, 13 пользователей
   (3 админа), 353 оценки, 22 в избранном, 10 коллекций, 2 группы, 3140 кандидатов; ошибок переноса 0, счётчики оценок
   совпали с Firestore у всех мест. 9 профилей без аккаунта в Firebase Auth (аккаунт удалён): 2 с оценками (97 оценок)
   перенесены обезличенными пользователями `status = 'deleted'` — оценки не теряются (раздел 5b), 7 пустых пропущены.
   Правила, уточнённые на данных: часы «Open 24 hours» и «24/7» → 00:00–24:00; пустые часы — неизвестны, а не
   «закрыто»; строка кануна праздника — отдельная, дни 0–6; одинаковые лето и зима → `season = 'all'`; ссылки
   Google Maps поиском (494) не переносим, настоящие (goo.gl, g.co — 98) храним; старые адреса `toLegacySlug` (62) →
   `place_slug_history`; одно фото у нескольких мест — одна строка `media`.
4. ~~Сервисы бэкенда на SQL, Redis убираем~~ — сделано 2026-12-04 (раздел 7). Staging не понадобился: пользователей нет,
   нагрузочный тест прогнан по проду после переключения — снимок мест в памяти не нужен (решение 9).
5. Скрипты пайплайна (`candidates-sync.js`, `upload-candidates.js`) на новые таблицы.
6. ~~Переключение~~ — 2026-12-05: выгрузка в 09:49 UTC, перенос в Postgres на Railway, мерж в main в 10:04 UTC.
   Проверено на проде: все публичные эндпоинты, вход админа (роль из базы), модерация, страницы сайта; сброшено
   6070 страниц Next. До шага 5 пайплайн не запускать: он пишет в Firestore, который сайт больше не читает.
   Firestore не трогаем — откат на него возможен. Живых пользователей нет, новых оценок не будет: откат ничего не теряет.
7. Роли guide и moderator, выдача ролей в админке, очередь модерации — уже на новой базе.

## 9. Решения и открытые вопросы

Решено:

- Соулмейты видны открыто (имя, аватар, совпадение), их оценки — нигде.
- Ролей у человека может быть несколько: `guide`, `moderator`, `admin`; не вложены друг в друга; раздаёт только админ.
  В `product-design/docs/01-product/roles.md` роли накопительные, а гидом становятся сами из профиля — документ продукта
  надо обновить.
- Шкала оценок 1–10.
- Премиум переносим в `subscriptions` (2 пользователя), как он будет работать — решим позже.
- Регион, город, страна места вычисляются из координат по границам областей и сохраняются в `area_id`.
- Регионы: 18 штук из OSM по правилам раздела 3.2, Иудея и Самария главнее остальных (`tools/areas`).
  Фильтр — 7 пунктов: 4 группы регионов (Север, Хайфа и Кармель, Центр, Юг) и 3 региона без группы.
- Теги — справочник в базе с переводами и иконками, добавляет админ без деплоя.
- Вход остаётся на Firebase Auth.
- Фото пока остаются внешними ссылками; `media` сразу готова к переносу в блоб-хранилище (server #51).
- Бэкапы — после переезда, server #38.
- Типы API: источник правды — zod-схемы в бэкенде; отдельного репозитория контрактов не делаем.
- В эту миграцию: `content_hash`/`source_hash` у переводов, `areas.path`, представления для публичного чтения,
  статус `deleted` у пользователя. Таблицы будущих фич (маршруты, поездки, баны, правки, интересы, рекомендации)
  создаём вместе с фичами — схема выше показывает, как они встанут. `subscriptions` создана сразу: у 2 пользователей
  есть премиум, его надо перенести.
- Сделано при реализации сверх текста выше: `places.version` (правка не затирает чужую), составной ключ
  `(category, 'category')` → `tags(key, group_key)` — категорией может быть только тег группы category;
  `places.updated_at` не меняется от новой оценки и пересчёта веса (lastmod в sitemap); `tag_group_translations`
  (подписи групп в фильтрах); `areas.timezone`; `place_candidates.stage` и `extra jsonb` для прочих полей пайплайна;
  `collections.created_by`, `place_media.caption` (подпись фото у места: админка её показывает и правит). Все списки значений — `text` + `check`, а не enum-типы: их проще расширять.
  Точка в коде — `{ lng, lat }` по именам. id новых таблиц — `uuidv7()`.
- Удаление аккаунта: оценки обезличиваются; маршруты и комментарии — по выбору пользователя удаляются целиком или
  остаются без автора (раздел 5b, server #39).
- Рекомендации — отдельный модуль: читает оценки и места, отдаёт соулмейтов, прогноз оценки и рекомендации.
  Алгоритм прорабатываем отдельно (server #54).
- Пайплайн ходит в базу через API бэкенда, а не напрямую.

Открыто:

1. ~~PostGIS на Railway~~ — выяснено 2026-12-04: стандартный Postgres Railway (образ `postgres-ssl`) PostGIS не содержит.
   Шаблоны PostGIS на Railway — сторонние, поэтому сервис `Postgres` создан 2026-12-04 прямо из официального образа
   `postgis/postgis:18-3.7` (Postgres 18.7, PostGIS 3.7 — как локально) с томом `/var/lib/postgresql`. Бэкенду прописан
   `DATABASE_URL` по внутренней сети (`postgres.railway.internal`). PostGIS есть, `uuidv7()` есть.
   `pgvector` в нём нет — понадобится только для векторов в рекомендациях, тогда свой образ на его основе.
   Переход 17 → 18 позже не нужен: сразу 18.
2. Календарь праздников для часов работы и «открыто сейчас» — server #57.
