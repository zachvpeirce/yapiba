-- Search: accents are ignored, names forgive slips, and messages are found by their words.
-- All three extensions come with Postgres and may be added by the database's owner.
CREATE EXTENSION IF NOT EXISTS unaccent;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE EXTENSION IF NOT EXISTS fuzzystrmatch;--> statement-breakpoint
-- Lowercased and without accents. `unaccent` alone may not be used in a stored column.
CREATE FUNCTION search_plain(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT lower(public.unaccent('public.unaccent'::regdictionary, normalize(value, NFC))) $$;--> statement-breakpoint
-- The words, one space before each, so the start of a word is a plain text search.
CREATE FUNCTION search_text(value text) RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT ' ' || btrim(regexp_replace(public.search_plain(value), '[[:space:][:punct:]]+', ' ', 'g')) $$;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "search_text" text
	GENERATED ALWAYS AS (public.search_text(left("text", 100000))) STORED;--> statement-breakpoint
ALTER TABLE "message" ADD COLUMN "search_words" tsvector
	GENERATED ALWAYS AS (to_tsvector('english', public.search_plain(left("text", 100000)))) STORED;
