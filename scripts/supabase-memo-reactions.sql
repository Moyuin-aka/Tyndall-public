-- Run once in the same Supabase project's SQL Editor, before deploying the UI.
-- Anonymous visitor tokens are browser-generated secrets; only hashes are stored.
-- Clients may call the two RPCs below, but cannot read or mutate raw reactions.
-- Function security follows https://supabase.com/docs/guides/database/functions
begin;

create table if not exists public.memo_reactions (
  memo_id uuid not null references public.memos(id) on delete cascade,
  visitor_hash text not null,
  created_at timestamptz not null default now(),
  primary key (memo_id, visitor_hash)
);
alter table public.memo_reactions enable row level security;
revoke all on public.memo_reactions from public, anon, authenticated;

create or replace function public.get_memo_reactions(
  p_memo_ids uuid[],
  p_visitor_token uuid default null
)
returns table (memo_id uuid, reaction_count bigint, liked boolean)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if coalesce(cardinality(p_memo_ids), 0) > 50 then
    raise exception 'At most 50 memos per request' using errcode = '22023';
  end if;
  return query
    select m.id, count(r.memo_id),
      coalesce(bool_or(r.visitor_hash = encode(sha256(convert_to(p_visitor_token::text, 'UTF8')), 'hex')), false)
    from public.memos m
    left join public.memo_reactions r on r.memo_id = m.id
    where m.id = any(p_memo_ids) and m.visibility = 'public'
    group by m.id;
end;
$$;

-- Set an explicit state instead of toggling: retries never create extra likes.
create or replace function public.set_memo_reaction(
  p_memo_id uuid,
  p_visitor_token uuid,
  p_liked boolean
)
returns table (memo_id uuid, reaction_count bigint, liked boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  v_hash text;
begin
  if p_visitor_token is null or p_liked is null then
    raise exception 'Visitor token and reaction state are required' using errcode = '22023';
  end if;
  -- Lock the memo while checking visibility, including concurrent admin changes.
  perform 1 from public.memos m
    where m.id = p_memo_id and m.visibility = 'public' for share;
  if not found then
    raise exception 'Memo not available' using errcode = '22023';
  end if;
  v_hash := encode(sha256(convert_to(p_visitor_token::text, 'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended(p_memo_id::text || v_hash, 0));
  if p_liked then
    insert into public.memo_reactions (memo_id, visitor_hash)
      values (p_memo_id, v_hash) on conflict do nothing;
  else
    delete from public.memo_reactions r
      where r.memo_id = p_memo_id and r.visitor_hash = v_hash;
  end if;
  return query select * from public.get_memo_reactions(array[p_memo_id], p_visitor_token);
end;
$$;

revoke all on function public.get_memo_reactions(uuid[], uuid) from public;
revoke all on function public.set_memo_reaction(uuid, uuid, boolean) from public;
grant execute on function public.get_memo_reactions(uuid[], uuid) to anon, authenticated;
grant execute on function public.set_memo_reaction(uuid, uuid, boolean) to anon, authenticated;
notify pgrst, 'reload schema';
commit;
