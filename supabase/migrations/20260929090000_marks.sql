-- Znacky u her: srdicko („oblibene“) nebo zarovka („zajima me“). Hra muze mit
-- vzdy jen jednu, proto je klic dvojice uzivatel + hra, ne samostatne id.
--
-- Odznaceni je `mark = null`, ne DELETE. Radek zustava jako nahrobek se svym
-- casem, jinak by synchronizace z jineho zarizeni smazanou znacku vzkrisila —
-- nepritomnost radku a „jeste o tom nevim“ nejdou od sebe odlisit.
create table if not exists public.marks (
  user_id    uuid not null references auth.users on delete cascade,
  game_id    bigint not null,
  mark       text check (mark in ('fav', 'interest')),
  updated_at timestamptz not null default now(),
  primary key (user_id, game_id)
);

-- Klient si pri synchronizaci tahne jen to, co se zmenilo od minule.
create index if not exists marks_sync on public.marks (user_id, updated_at);

-- Bez tohohle radku je tabulka verejna. Politika nize je bez nej k nicemu.
alter table public.marks enable row level security;

drop policy if exists "vlastni znacky" on public.marks;
create policy "vlastni znacky" on public.marks
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- Projekt ma vypnute automaticke vystavovani novych tabulek, takze bez tehle
-- casti by Data API tabulku nevidelo vubec. Prava dostava jen `authenticated`;
-- `anon` k znackam nema co delat, neprihlaseny clovek je drzi v localStorage.
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.marks to authenticated;

-- `updated_at` razitkuje server. Kdyby si ho psal klient, stacily by hodiny
-- jednoho telefonu o hodinu napred a prebijely by spravne zapisy odjinud.
create or replace function public.touch_marks()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists marks_touch on public.marks;
create trigger marks_touch
  before insert or update on public.marks
  for each row execute function public.touch_marks();
