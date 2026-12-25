-- Supabase SQL Editor / PostgreSQL. Run once in the intended project.
-- No client access to the private tables; public RPCs enforce room/participant tokens.
begin;
create schema if not exists toolbox_bingo_private;
revoke all on schema toolbox_bingo_private from public, anon, authenticated;
create table if not exists toolbox_bingo_private.settings (
  singleton boolean primary key default true check(singleton),
  passcode uuid not null default gen_random_uuid()
);
insert into toolbox_bingo_private.settings(singleton) values(true) on conflict do nothing;
create table if not exists toolbox_bingo_private.rooms (
  code text primary key check (code ~ '^[A-F0-9]{8}$'),
  host uuid not null unique default gen_random_uuid(),
  created_at timestamptz not null default now(),
  phase text not null default 'waiting' check(phase in ('waiting','running','finished')),
  drawn integer[] not null default '{}'
);
create table if not exists toolbox_bingo_private.players (
  code text not null references toolbox_bingo_private.rooms(code) on delete cascade,
  token uuid not null,
  name text not null check(char_length(name) between 1 and 24),
  card integer[] not null check(cardinality(card)=25),
  bingo_at integer,
  reach boolean not null default false,
  primary key(code,token),
  unique(code,card)
);
create unique index if not exists toolbox_bingo_player_name_unique on toolbox_bingo_private.players(code,lower(name));
revoke all on all tables in schema toolbox_bingo_private from public, anon, authenticated;
alter table toolbox_bingo_private.settings enable row level security;
alter table toolbox_bingo_private.rooms enable row level security;
alter table toolbox_bingo_private.players enable row level security;

create or replace function toolbox_bingo_private.card()
returns integer[] language sql volatile set search_path='' as $$
  with cols as (
    select c, array(select n from generate_series(c*15+1,c*15+15) as n order by random() limit 5) as nums
    from generate_series(0,4) as c
  )
  select array_agg(case when r=2 and c=2 then 0 else nums[r+1] end order by r,c)
  from generate_series(0,4) as r cross join cols;
$$;
create or replace function toolbox_bingo_private.status(p_card integer[], p_drawn integer[])
returns integer language sql immutable set search_path='' as $$
  -- Return minimum missing numbers over all twelve lines (0=bingo, 1=reach).
  with lines(idx) as (
    select array[r*5+1,r*5+2,r*5+3,r*5+4,r*5+5] from generate_series(0,4) as r
    union all
    select array[c+1,c+6,c+11,c+16,c+21] from generate_series(0,4) as c
    union all select array[1,7,13,19,25]
    union all select array[5,9,13,17,21]
  )
  select min((select count(*) from unnest(idx) as i where p_card[i]<>0 and not(p_card[i]=any(p_drawn))))::integer from lines;
$$;

create or replace function public.toolbox_bingo_create(p_passcode text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r toolbox_bingo_private.rooms%rowtype;
begin
  if not exists(select 1 from toolbox_bingo_private.settings where passcode::text=p_passcode) then
    raise exception 'BINGO:主催者コードが違います。';
  end if;
  -- Serialize host room creation; room code collisions are handled explicitly.
  perform pg_advisory_xact_lock(907051104::bigint);
  if (select count(*) from toolbox_bingo_private.rooms where created_at > now()-interval '2 days' and phase<>'finished')>=20 then
    raise exception 'BINGO:同時に開催できるルーム数の上限です。';
  end if;
  loop
    insert into toolbox_bingo_private.rooms(code) values(upper(substr(replace(gen_random_uuid()::text,'-',''),1,8)))
    on conflict(code) do nothing returning * into r;
    exit when found;
  end loop;
  return jsonb_build_object('code',r.code,'token',r.host);
end;
$$;

create or replace function public.toolbox_bingo_join(p_code text,p_token uuid,p_name text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r toolbox_bingo_private.rooms%rowtype; candidate integer[];
begin
  p_code:=upper(trim(p_code));
  p_name:=trim(p_name);
  if p_token is null or p_name is null or char_length(p_name) not between 1 and 24 then raise exception 'BINGO:ニックネームが無効です。'; end if;
  select * into r from toolbox_bingo_private.rooms where code=p_code and created_at>now()-interval '2 days' for update;
  if not found then raise exception 'BINGO:ルームが見つかりません。'; end if;
  if p_token=r.host then raise exception 'BINGO:参加情報が無効です。'; end if;
  if exists(select 1 from toolbox_bingo_private.players where code=p_code and token=p_token) then
    return jsonb_build_object('code',p_code,'token',p_token);
  end if;
  if r.phase<>'waiting' then raise exception 'BINGO:参加受付は終了しました。'; end if;
  if (select count(*) from toolbox_bingo_private.players where code=p_code)>=150 then raise exception 'BINGO:満員です。'; end if;
  if exists(select 1 from toolbox_bingo_private.players where code=p_code and lower(name)=lower(p_name)) then raise exception 'BINGO:そのニックネームは使われています。'; end if;
  loop
    candidate:=toolbox_bingo_private.card();
    exit when not exists(select 1 from toolbox_bingo_private.players where code=p_code and card=candidate);
  end loop;
  insert into toolbox_bingo_private.players(code,token,name,card) values(p_code,p_token,p_name,candidate);
  return jsonb_build_object('code',p_code,'token',p_token);
end;
$$;

create or replace function public.toolbox_bingo_snapshot(p_code text,p_token uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare r toolbox_bingo_private.rooms%rowtype; p toolbox_bingo_private.players%rowtype; base jsonb; roster jsonb; host boolean;
begin
  select * into r from toolbox_bingo_private.rooms where code=p_code and created_at>now()-interval '2 days';
  if not found or p_token is null then raise exception 'BINGO:ルームが見つかりません。'; end if;
  host:=r.host=p_token;
  if not host then
    select * into p from toolbox_bingo_private.players where code=p_code and token=p_token;
    if not found then raise exception 'BINGO:参加情報が見つかりません。'; end if;
  end if;
  select jsonb_build_object('code',r.code,'phase',r.phase,'drawn',r.drawn,'total',count(*),
    'reach_count',count(*) filter (where reach and bingo_at is null),
    'win_count',count(*) filter (where bingo_at is not null))
    into base from toolbox_bingo_private.players where code=p_code;
  if host then
    select coalesce(jsonb_agg(jsonb_build_object('name',name,'bingo_at',bingo_at,'reach',reach) order by bingo_at nulls last,name),'[]'::jsonb)
      into roster from toolbox_bingo_private.players where code=p_code;
    return base||jsonb_build_object('role','host','players',roster);
  end if;
  return base||jsonb_build_object('role','player','player',jsonb_build_object('name',p.name,'card',p.card,'bingo_at',p.bingo_at,'reach',p.reach));
end;
$$;

create or replace function public.toolbox_bingo_draw(p_code text,p_token uuid,p_expected integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r toolbox_bingo_private.rooms%rowtype; n integer; new_drawn integer[]; cnt integer;
begin
  select * into r from toolbox_bingo_private.rooms where code=p_code and host=p_token and created_at>now()-interval '2 days' for update;
  if not found then raise exception 'BINGO:主催者のみ操作できます。'; end if;
  if cardinality(r.drawn) is distinct from p_expected then return jsonb_build_object('ok',true); end if;
  if r.phase='finished' then raise exception 'BINGO:抽選は終了しました。'; end if;
  select v into n from generate_series(1,75) as v where not(v=any(r.drawn)) order by random() limit 1;
  if n is null then return jsonb_build_object('ok',true); end if;
  new_drawn:=array_append(r.drawn,n);
  cnt:=cardinality(new_drawn);
  update toolbox_bingo_private.rooms set drawn=new_drawn,phase=case when cnt=75 then 'finished' else 'running' end where code=p_code;
  update toolbox_bingo_private.players as pl
  set bingo_at=case when toolbox_bingo_private.status(pl.card,new_drawn)=0 then coalesce(pl.bingo_at,cnt) else pl.bingo_at end,
      reach=(toolbox_bingo_private.status(pl.card,new_drawn)=1 and pl.bingo_at is null)
  where pl.code=p_code;
  return jsonb_build_object('ok',true);
end;
$$;

create or replace function public.toolbox_bingo_finish(p_code text,p_token uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  update toolbox_bingo_private.rooms set phase='finished' where code=p_code and host=p_token and created_at>now()-interval '2 days';
  if not found then raise exception 'BINGO:主催者のみ操作できます。'; end if;
  return jsonb_build_object('ok',true);
end;
$$;

revoke all on all functions in schema toolbox_bingo_private from public,anon,authenticated;
revoke all on function public.toolbox_bingo_create(text),public.toolbox_bingo_join(text,uuid,text),public.toolbox_bingo_snapshot(text,uuid),public.toolbox_bingo_draw(text,uuid,integer),public.toolbox_bingo_finish(text,uuid) from public,anon,authenticated;
grant execute on function public.toolbox_bingo_create(text),public.toolbox_bingo_join(text,uuid,text),public.toolbox_bingo_snapshot(text,uuid),public.toolbox_bingo_draw(text,uuid,integer),public.toolbox_bingo_finish(text,uuid) to anon, authenticated;
commit;
-- 管理者だけが次のクエリで主催者コードを取得できます（公開リポジトリに保存しない）。
-- select passcode from toolbox_bingo_private.settings;
-- イベント終了後の不要データ削除（ルーム・参加者をまとめて削除）。
-- delete from toolbox_bingo_private.rooms where created_at < now()-interval '2 days';
