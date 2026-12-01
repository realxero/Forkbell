-- Schema v36: where Bell's numbers for a food came from, so the diary can show
-- it: its own estimate, a web search, a food database, a label photo, or a
-- number the person stated. Null for foods people make or pick themselves.
alter table foods add column origin text check (origin in ('estimate', 'web', 'database', 'label', 'stated'));
