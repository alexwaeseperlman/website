-- Mandarin flashcards (/mandarin/): review progress, kept here so it follows you between devices.
-- Same Supabase project as Turns, its own table. Safe to run again.
--
-- No sign-in. The page makes a random sync code and keeps it in localStorage; typing the same code on
-- another device shares the progress. The table can't be read or written from the browser: the only
-- way in is mandarin_sync below, which only ever touches the rows of the code it is given.

create table if not exists public.mandarin_progress (
  code text   not null,
  card text   not null,                 -- "<word id>.read" or "<word id>.speak"
  span bigint not null,                 -- current interval, ms
  due  bigint not null,                 -- next review, ms since epoch
  at   bigint not null,                 -- when it was last rated, ms since epoch
  primary key (code, card)
);
-- FSRS memory state. Empty on rows written before the page used FSRS; it rebuilds them from span.
alter table public.mandarin_progress add column if not exists s double precision;   -- stability, days
alter table public.mandarin_progress add column if not exists d double precision;   -- difficulty, 1 to 10
alter table public.mandarin_progress add column if not exists first bigint;         -- first rated, ms since epoch

-- Every rating ever given, one row each, so the FSRS weights can later be fitted to the real history.
create table if not exists public.mandarin_reviews (
  code  text     not null,
  card  text     not null,
  at    bigint   not null,              -- when it was rated, ms since epoch
  grade smallint not null,              -- 1 Again, 2 Hard, 3 Good, 4 Easy
  span  bigint,                         -- interval it was given, ms
  s     double precision,               -- stability after the rating
  d     double precision,               -- difficulty after the rating
  primary key (code, card, at)
);
alter table public.mandarin_progress enable row level security;
alter table public.mandarin_reviews enable row level security;
revoke all on public.mandarin_progress, public.mandarin_reviews from anon, authenticated;

-- Takes the browser's records ({card: {span, due, at, s, d, first}}), keeps whichever side rated each card last,
-- and returns everything stored under the code in the same shape. A "_log" entry, if present, is a list of
-- ratings ([{card, at, grade, span, s, d}]) to add to the history; sending one twice is harmless.
create or replace function public.mandarin_sync(p_code text, p_records jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if p_code is null or p_code !~ '^[a-z0-9]{10,40}$' then raise exception 'bad code'; end if;
  if jsonb_typeof(p_records) = 'object' then
    if (select count(*) from jsonb_object_keys(p_records)) > 2000 then raise exception 'too many records'; end if;
    if jsonb_typeof(p_records->'_log') = 'array' then
      if jsonb_array_length(p_records->'_log') > 5000 then raise exception 'too many reviews'; end if;
      insert into mandarin_reviews (code, card, at, grade, span, s, d)
      select p_code, l->>'card', (l->>'at')::bigint, (l->>'grade')::smallint, (l->>'span')::bigint,
             (l->>'s')::double precision, (l->>'d')::double precision
      from jsonb_array_elements(p_records->'_log') l
      where l->>'card' ~ '^[a-z0-9]{1,20}\.(read|speak)$' and (l->>'grade')::int between 1 and 4
      on conflict do nothing;
    end if;
    insert into mandarin_progress (code, card, span, due, at, s, d, first)
    select p_code, r.key, (r.value->>'span')::bigint, (r.value->>'due')::bigint, (r.value->>'at')::bigint,
           (r.value->>'s')::double precision, (r.value->>'d')::double precision, (r.value->>'first')::bigint
    from jsonb_each(p_records) r
    where r.key ~ '^[a-z0-9]{1,20}\.(read|speak)$'
    on conflict (code, card) do update set span = excluded.span, due = excluded.due, at = excluded.at,
                                           s = excluded.s, d = excluded.d, first = excluded.first
      where excluded.at > mandarin_progress.at;
  end if;
  return coalesce((select jsonb_object_agg(card, jsonb_build_object('span', span, 'due', due, 'at', at, 's', s, 'd', d, 'first', first))
                   from mandarin_progress where code = p_code), '{}'::jsonb);
end $$;
revoke all on function public.mandarin_sync(text, jsonb) from public;
grant execute on function public.mandarin_sync(text, jsonb) to anon, authenticated;
