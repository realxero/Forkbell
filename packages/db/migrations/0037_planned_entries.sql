-- Schema v37: planned food. A planned entry sits in the diary greyed out and
-- counts toward nothing (totals, streaks, progress) until you tap it to say
-- you ate it. Same table, so the add flow, edits and the offline queue just work.
alter table diary_entries add column planned boolean not null default false;
