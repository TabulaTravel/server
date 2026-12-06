-- Tier для мест без него (добавлены вручную, не через пайплайн). Шкала пайплайна (prompts/value.md) — масштаб истории:
-- S — смотровые, пикник, кемпинги, прогулки; M — место с историей; L — крупная история. Только там, где tier ещё пуст.

UPDATE places SET tier = 'L' WHERE tier IS NULL AND id IN (
  'R78SMRjQnaRSlOXDOm6T', -- Bahai Gardens
  'eND0M1kjXcbEVrSiscBS', -- Basilica of the Annunciation and Historic Center of Nazareth
  'D042dl2cHUzb3CtP2GxM', -- Beit Shean
  'GHQc2cbkbLIjF5JiHt22', -- Caesarea National Park
  'bRKJOXtUfN6IVSWG2cx6', -- Caves of Mount Carmel
  'ugLABuH8QmFHHUnrrBve', -- Church of the Holy Sepulchre
  'BFRVi9D2gE3op3wh1eH6', -- Deir Al-Mukhraqa Carmelite Monastery
  'cWFCSUL5zWpVjSuruwFb', -- Ein Gedi
  '7m9GQui0vKoQA6SjrLxd', -- Gethsemane
  '1bu55603jCpimOAj3rUI', -- Incense Route - Desert Cities in the Negev
  'RngE9MyzCSQc59JPIbTM', -- Jerusalem Walls and City of David
  'xzYLoB188IrQV8npt70r', -- Kfar Nahum National Park
  'ZaopLHnZDjdWMjn9hdgY', -- Mamshit National Park
  'yKHu6cJ77jQyXMw506pN', -- Mareshah and Beit Guvrin Caves
  'qmMQrLUbEYAfxzNwpetP', -- Masada Fortress
  'XDdrnFpMo1H8KIwgXdSR', -- Mount Tabor
  'cq14kJILKpnAyFOu63pR', -- Nebi Shueib (Nabi Shuayb)
  'fP69dR8JAs0xl9vmpkz6', -- Necropolis of Beit Shearim
  'xhEQk2Mc4y81LpcppP1o', -- Old City Akko
  'ZUqtArDuYpjekRfArVn6', -- Old City of Jaffa
  'ysOiOwwzkrnmygg1kOPK', -- Old City of Jerusalem
  '1xpvrofeP7M9SdFwaUhq', -- Room of the Last Supper
  'jB1TBevhBH9P5jbiHmND', -- Tel Beer Sheva
  'ST2tATxMje6luzBUSVDV', -- Tel Hazor
  '0Jgy1moIsu9Wi9cjfsoZ', -- Tel Megiddo
  'QJCMio2Y8a5uiwlCnBzd', -- The White City of Tel Aviv
  'pUBh5Cuon5AarmIrXjZ4', -- Western Wall
  '8pQ7oGz7YgvPIidWgBqX' -- Zippori National Park
);
--> statement-breakpoint
UPDATE places SET tier = 'M' WHERE tier IS NULL AND id IN (
  'euWlFvtFF3svyUpk7Pac', -- Achziv National Park
  'kIKjOJbaoqjYOB2sugIo', -- Alexander River National Park
  'TWUEM62E5DeZHhrDbvQ1', -- Antipatris
  'iZQ5pHEXyhj3rNo6Zpqo', -- Arsuf (Apollonia)
  '8MtwOI4sfwTxqOw5zUJJ', -- Ashkelon National Park
  'MAb7cR73jDh2ZIDND91T', -- Baram National Park
  'HulhVf3aOkTQlDrkd4pD', -- Beit Alfa Synagogue
  '4QG5qEB6YUApt0fhXsFS', -- Beit Itab National Park
  'cQqDwDT4CNxtHH1SveYr', -- Belvoir National Park
  'QztyJWHQHbgBCGSt0RvX', -- Ben Yehuda Street
  'mMSfL8XiwB01iTwuzKKD', -- Carmel National Park
  'NSmO8fqkion0zvqvLREj', -- Castel National Park
  'kUuvbQNbPrwQoqAMnh8c', -- Ein Afek
  'qa35OI2nLh2SqHMhKmOa', -- Ein Avdat National Park
  '1SXid7yAyyqgDl70OTB7', -- Ein Hemed National Park
  'SByPXNQOclcAmg9wldds', -- Emek Tzurim National Park
  'n19W3jy1kkonOKjFlQUb', -- Hamat Tiberias National Park
  'EeXqedF8FFeuxGw7jcH2', -- Hippos (Sussita) National Park
  'T1a0PJnr1UUimQqfX4TH', -- Hof HaSharon National Park
  'NlP8Yiiwy3I68QFBkGLN', -- Hof Palmahim
  'AALTl8wz226dFaNPWBu9', -- Horns of Hattin
  'TzYOixtSujg2zxicXSkx', -- Hurvat Minim
  'H5CDn9Y0dKfIXtHOqgth', -- Korazim National Park
  'mTsYRcjXMmzhdIC8AZXL', -- Kursi National Park
  'uxM4B58ekbUsoYgCZKsM', -- Maayan Harod National Park
  'kX0PaCV6W2sw89eYO023', -- Mazor Mausoleum
  'rG9gjnXQfmOKwsk6tQHt', -- Migdal Tzedek National Park
  'YSLOMHGjSmiy879um3AS', -- Montfort Fortress
  'StEv0TssyFZssJO6UY11', -- Mount Arbel
  'NWZ0inrXHmRQL9JKYP3Y', -- Negev Brigade Monument
  '0OMp17HrCaNR2Mi1iZx6', -- Nimrod Fortress
  'pNSfXncakA7JA3QSxgec', -- Nitzana
  'Z14WD4mhXrppu9QKJBLU', -- Ramat Hanadiv
  '9WwwoNgXWvwyU6aUoXoJ', -- Rosh HaNikra Grottoes
  'VobTpClNt8Z0isZIIWhr', -- Rothschild Boulevard
  '7hRdwkKWYWbRJZt6FF2w', -- Sde Amudim
  'mCWKyR9LVEM8fDkLdcNl', -- Sidna Ali Mosque
  'qUk7fgUNXzlaDOmHzvF6', -- Tel Arad
  'wvL7yp24fjARI6EefLLI', -- Tel Dor
  '7Qzhyo16Jo5yvGkYOjyK', -- Tel Gezer
  'fgKGwRJiXPk2nnRHqwQv', -- Tel Kedesh
  'PsCXl6hxGVFTDjOozNvq', -- Tel Lachish
  'DGA9sPdYw57UsKUoenVm', -- Tel Shikmona
  'e7s77PbUy8aKxkOTCjqi', -- Tel Tzafit
  'Q9LYJqsY5fuH30RWimXo', -- Usha
  'to9Iuz1Qf3kpB5Pp8kuW', -- Yardenit
  'Gt4Yq9c8wflWnT9l3QDz' -- Yehiam Fortress National Park
);
--> statement-breakpoint
UPDATE places SET tier = 'S' WHERE tier IS NULL AND id IN (
  '45GexW85W5jqwCN2BxKE', -- Agamon Hefer
  'ViAkZOA0Z39UcJqWpFkX', -- Ancient Sycamore Tree
  'UcYgbN0KZtPcMuy9D0aO', -- Ashalim Power Station
  '1Cfp7CgXrl95wemDsjgX', -- Avichail Park
  '8KuCHb13jYP3lDNFYaGc', -- Carmel Stavs Camping
  'KNgaLTuFUMGcsq9V8LE5', -- Ein Bokek Beaches
  'BKVnPusStjtp0Vwp8aY9', -- Ein Hashofet Forest
  'd8vTcCHbZgNoXqdfDRTN', -- Eshkol National Park
  'XZi907HlBYh7Nph6fO2p', -- Gan HaShlosha
  'zZ7hN1TFgGcRYz3m6DVr', -- Haifa Promenade
  'd9Ca0As9rOt8aT3TS6sD', -- Hof Gador
  'UiKgKx2vbrops7Wnu1rU', -- Horshat Tal National Park
  'q9IeAVc6yi8CSISmb8Mq', -- Keshet Cave
  'YvDm0ckwwM2XXeGSqI1t', -- Kinneret Beach with Picnic Area
  'cCOPPecDqGWygSVbCV8F', -- Kiryat Ata Forest
  'yy0IQAkgClOuSqWDmTZx', -- Little Switzerland Park
  'baYT2CEXVrHJzpJ1J8bG', -- Mini Israel Park
  'WbAf2WfyR7mkMF9Uplip', -- Mount Barkan Lookout
  'gZ7JlSSsN79Ek4K3px3I', -- Nahal Rubin
  'ruPpGUguHPPVlzbzw78R', -- Nahal Zalmon
  'naa6LaCRdRbAfJ37CIgl', -- Nesher Park with Suspension Bridges
  'UnPA00ZMH9CeaGxFkQf1', -- Netanya Promenade
  'rpYb2htxl8WKIy21fnwJ', -- Park for the Blind, Ben Shemen Forest
  'rh5dE19AX3mvndnBI8o7', -- Parod Falls
  'tddzFIt6n0PzqFV4N3Ga', -- Tel Aviv Promenade
  'gWH9ZptPnNsnNW5CryoU', -- Tzippori Forest
  'YdWZkEdvicPIApFFAJCC', -- Yarkon Park
  'H9iynQrXnTMcPRFASBio' -- Zur Natan Park
);
