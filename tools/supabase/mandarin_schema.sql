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
alter table public.mandarin_progress enable row level security;
revoke all on public.mandarin_progress from anon, authenticated;

-- Takes the browser's records ({card: {span, due, at}}), keeps whichever side rated each card last,
-- and returns everything stored under the code in the same shape.
create or replace function public.mandarin_sync(p_code text, p_records jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if p_code is null or p_code !~ '^[a-z0-9]{10,40}$' then raise exception 'bad code'; end if;
  if jsonb_typeof(p_records) = 'object' then
    if (select count(*) from jsonb_object_keys(p_records)) > 2000 then raise exception 'too many records'; end if;
    insert into mandarin_progress (code, card, span, due, at)
    select p_code, r.key, (r.value->>'span')::bigint, (r.value->>'due')::bigint, (r.value->>'at')::bigint
    from jsonb_each(p_records) r
    where r.key ~ '^[a-z0-9]{1,20}\.(read|speak)$'
    on conflict (code, card) do update set span = excluded.span, due = excluded.due, at = excluded.at
      where excluded.at > mandarin_progress.at;
  end if;
  return coalesce((select jsonb_object_agg(card, jsonb_build_object('span', span, 'due', due, 'at', at))
                   from mandarin_progress where code = p_code), '{}'::jsonb);
end $$;
revoke all on function public.mandarin_sync(text, jsonb) from public;
grant execute on function public.mandarin_sync(text, jsonb) to anon, authenticated;
