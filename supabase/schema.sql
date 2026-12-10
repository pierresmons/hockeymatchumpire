-- HockeyMatch web : schéma Supabase (étape 3)
-- À exécuter une seule fois dans SQL Editor > New query > Run.

-- 1. Matchs de l'arbitre (copie complète, privée)
create table if not exists public.matches (
  id          uuid primary key,
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  data        jsonb not null,
  deleted     boolean not null default false,
  updated_at  timestamptz not null default now()
);

alter table public.matches enable row level security;

create policy "matches: lecture par le propriétaire" on public.matches
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "matches: ajout par le propriétaire" on public.matches
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "matches: modification par le propriétaire" on public.matches
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "matches: suppression par le propriétaire" on public.matches
  for delete to authenticated using (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.matches to authenticated;

-- 2. Partages pour les parents (vue publique, numéros uniquement, sans noms)
create table if not exists public.shares (
  token       text primary key check (char_length(token) >= 20),
  match_id    uuid not null references public.matches(id) on delete cascade,
  owner_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  enabled     boolean not null default true,
  snapshot    jsonb,
  expires_at  timestamptz,
  updated_at  timestamptz not null default now()
);

create index if not exists shares_match_id_idx on public.shares(match_id);

alter table public.shares enable row level security;

create policy "shares: lecture par le propriétaire" on public.shares
  for select to authenticated using (owner_id = (select auth.uid()));
create policy "shares: ajout par le propriétaire" on public.shares
  for insert to authenticated with check (owner_id = (select auth.uid()));
create policy "shares: modification par le propriétaire" on public.shares
  for update to authenticated using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy "shares: suppression par le propriétaire" on public.shares
  for delete to authenticated using (owner_id = (select auth.uid()));

grant select, insert, update, delete on public.shares to authenticated;

-- 3. Lecture publique d'un match partagé, uniquement avec le bon lien.
-- Les parents ne peuvent pas lister les matchs : ils doivent connaître le jeton.
create or replace function public.get_shared_match(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select s.snapshot
  from public.shares s
  where s.token = p_token
    and s.enabled
    and (s.expires_at is null or s.expires_at > now());
$$;

revoke all on function public.get_shared_match(text) from public;
grant execute on function public.get_shared_match(text) to anon, authenticated;
