begin;
alter table draft.draft_selections drop constraint draft_selections_method_check,
 add constraint draft_selections_method_check check(method in ('owner','commissioner','automatic'));

create table draft.autodraft_settings(
 draft_id uuid references draft.drafts, owner_id uuid references draft.owners,
 enabled boolean not null, targets jsonb not null, primary key(draft_id,owner_id)
);
create table draft.private_queues(
 draft_id uuid references draft.drafts, owner_id uuid references draft.owners,
 player_ids uuid[] not null, version bigint not null, primary key(draft_id,owner_id)
);
alter table draft.private_queues enable row level security;
alter table draft.autodraft_settings enable row level security;
revoke all on draft.private_queues,draft.autodraft_settings from public,anon,authenticated;

create function public.my_draft_queue(target uuid, ids uuid[] default null, expected_version bigint default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare team uuid; saved draft.private_queues; items jsonb;
begin
 perform draft.require_member(target);
 if ids is not null then
  perform 1 from draft.drafts where id=target and kind='startup' and status in ('setup','running','paused') for update;
  if not found then raise exception 'Queue is closed'; end if;
 end if;
 select a.owner_id into strict team from draft.owner_accounts a join draft.owners o on o.id=a.owner_id and o.active
 join draft.draft_participants p on p.owner_id=a.owner_id and p.draft_id=target where a.auth_user_id=auth.uid();
 select * into saved from draft.private_queues where draft_id=target and owner_id=team;
 if ids is not null then
  if expected_version is distinct from coalesce(saved.version,0) then raise exception 'Queue changed'; end if;
  if cardinality(ids)>500 or array_ndims(ids)>1 or cardinality(ids)<>(select count(distinct x) from unnest(ids)x)
   then raise exception 'Invalid queue'; end if;
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('player_id',p.player_id,'player_name',p.name,'sport',p.sport,
  'position',p.position) order by i.n),'[]') into items
 from unnest(coalesce(ids,saved.player_ids)) with ordinality i(id,n)
 join draft.draft_pool_players p on p.draft_id=target and p.player_id=i.id and p.eligible
 where not exists(select from draft.draft_selections s where s.draft_id=target and s.player_id=i.id and s.voided_at is null);
 if ids is not null then
  if jsonb_array_length(items)<>cardinality(ids) then raise exception 'Player unavailable'; end if;
  insert into draft.private_queues values(target,team,ids,expected_version+1)
   on conflict(draft_id,owner_id) do update set player_ids=excluded.player_ids,version=excluded.version returning * into saved;
 end if;
 return jsonb_build_object('version',coalesce(saved.version,0),'players',items,'owner_id',team);
end $$;

create function public.configure_autodraft(target uuid, team uuid, turn_on boolean, goals jsonb, expected_revision bigint)
returns void language plpgsql security definer set search_path='' as $$
declare d draft.drafts;
begin
 perform draft.require_member(target);
 select * into strict d from draft.drafts where id=target for update;
 if d.kind<>'startup' or d.status not in ('setup','running','paused') or d.revision is distinct from expected_revision
 or not exists(select from draft.draft_participants p join draft.owners o on o.id=p.owner_id and o.active
  where p.draft_id=target and p.owner_id=team) then raise exception 'Refresh draft settings'; end if;
 if turn_on is false and goals is null then
  if not exists(select from draft.owner_accounts where auth_user_id=auth.uid() and owner_id=team)
   then raise exception 'Only your own team'; end if;
  update draft.autodraft_settings set enabled=false where draft_id=target and owner_id=team and enabled;
  if not found then return; end if;
 else
  if not exists(select from draft.league_roles where auth_user_id=auth.uid() and role='commissioner')
   then raise exception 'Commissioner required'; end if;
  if goals is null or jsonb_typeof(goals)<>'object' or not goals ?& array['NFL','NBA','EPL','MLB','PGA']
   or (select count(*) from jsonb_each(goals))<>5
   or exists(select from jsonb_each(goals) where jsonb_typeof(value)<>'number' or value::text !~ '^[0-9]{1,3}$')
   or (select sum(value::int) from jsonb_each_text(goals))<>d.rounds then raise exception 'Invalid sport targets'; end if;
  if turn_on and not exists(select from draft.draft_ranking_versions where draft_id=target)
   then raise exception 'Fantrax rankings required'; end if;
  insert into draft.autodraft_settings values(target,team,turn_on,goals)
   on conflict(draft_id,owner_id) do update set enabled=turn_on,targets=goals;
 end if;
 update draft.drafts set revision=revision+1 where id=target;
 insert into draft.draft_events(draft_id,event_type,actor_user_id,payload)
 values(target,'autodraft_settings',auth.uid(),jsonb_build_object('owner_id',team,'enabled',turn_on));
end $$;
revoke all on function public.my_draft_queue(uuid,uuid[],bigint),public.configure_autodraft(uuid,uuid,boolean,jsonb,bigint) from public,anon;
grant execute on function public.my_draft_queue(uuid,uuid[],bigint),public.configure_autodraft(uuid,uuid,boolean,jsonb,bigint) to authenticated;

-- Extend the installed state projection without changing its access checks or ranking fields.
do $$
declare def text; patched text;
begin
 def:=pg_get_functiondef('public.draft_state(uuid)'::regprocedure);
 patched:=replace(def,'''selection_id'',s.id',$f$'automatic',coalesce(s.method='automatic',false),'selection_id',s.id$f$);
 if patched=def then raise exception 'Selection projection missing'; end if;
 def:=replace(patched,'''participants'',coalesce',$f$'autodraft',coalesce((select jsonb_agg(to_jsonb(a)) from draft.autodraft_settings a
 where a.draft_id=target and (exists(select from draft.league_roles r where r.auth_user_id=auth.uid() and r.role='commissioner')
 or exists(select from draft.owner_accounts m where m.auth_user_id=auth.uid() and m.owner_id=a.owner_id))),'[]'::jsonb),
 'participants',coalesce$f$);
 if patched=def then raise exception 'Participant projection missing'; end if;
 execute def;
 def:=pg_get_functiondef('draft.command(uuid,uuid,bigint,text,jsonb)'::regprocedure);
 patched:=replace(def,'if action=''expire'' then',$f$if action='expire' then
  if exists(select from draft.autodraft_settings a where a.draft_id=target and a.owner_id=slot.current_owner_id and a.enabled)
   then raise exception 'Automatic pick pending'; end if;$f$);
 if patched=def then raise exception 'Expiry guard missing'; end if;
 execute patched;
end $$;

-- Explicit preferences win. Otherwise balance sport fill ratios, then fill position gaps.
create function draft.auto_candidate(target uuid, team uuid, goals jsonb) returns uuid
language plpgsql stable set search_path='' as $$
declare chosen uuid; category record; needed text[]; deep text[];
begin
 select p.player_id into chosen from draft.private_queues q
 cross join lateral unnest(q.player_ids) with ordinality i(id,n)
 join draft.draft_pool_players p on p.draft_id=target and p.player_id=i.id and p.eligible
 where q.draft_id=target and q.owner_id=team and not exists(
 select from draft.draft_selections s where s.draft_id=target and s.player_id=p.player_id and s.voided_at is null)
 order by i.n limit 1;
 if found then return chosen; end if;
 for category in
  select g.key sport from jsonb_each_text(goals) g left join draft.draft_selections s
   on s.draft_id=target and s.owner_id=team and s.voided_at is null and s.sport::text=g.key
  group by g.key,g.value order by count(s.id)>=g.value::int,
   (count(s.id)+1)::numeric/nullif(g.value::int,0),g.key
 loop
  select array_agg(pos) into needed from (values
    ('NFL','QB',2),('NFL','WR',2),('NFL','RB',2),('NFL','TE',1),
    ('EPL','G',1),('EPL','D',3),('EPL','M',3),('EPL','F',2),
    ('NBA','G',2),('NBA','F',2),('MLB','INF',4),('MLB','OF',3),('MLB','P',5)
  ) slots(sp,pos,n) where sp=category.sport and n>(
   select count(*) from draft.draft_selections s join draft.draft_pool_players p
    on p.draft_id=s.draft_id and p.player_id=s.player_id
   where s.draft_id=target and s.owner_id=team and s.voided_at is null and s.sport::text=sp
    and pos=draft.auto_position(sp,p.position));
  -- Prefer depth at other positions once specialist slots have backups.
  select array_agg(pos) into deep from (values ('NFL','QB',3),('EPL','G',2),('MLB','P',10)) slots(sp,pos,n)
  where sp=category.sport and n<=(
   select count(*) from draft.draft_selections s join draft.draft_pool_players p
    on p.draft_id=s.draft_id and p.player_id=s.player_id
   where s.draft_id=target and s.owner_id=team and s.voided_at is null and s.sport::text=sp
    and pos=draft.auto_position(sp,p.position));
  select p.player_id into chosen from draft.draft_pool_players p
  join draft.draft_ranking_versions v on v.draft_id=p.draft_id
  left join draft.player_pool_entries e on e.import_id=p.import_id and e.player_id=p.player_id
  left join draft.player_source_ids src on src.id=e.source_id and src.provider='fantrax'
  left join draft.fantrax_rankings f on f.version=v.version and f.sport=category.sport
   and f.league_id=src.league_id and f.external_player_id=src.external_player_id
  where p.draft_id=target and p.sport=category.sport::draft.sport and p.eligible and p.prospect_catalog_id is null
   and not exists(select from draft.draft_selections s where s.draft_id=target and s.player_id=p.player_id and s.voided_at is null)
  order by f.rank is null,coalesce(draft.auto_position(category.sport,p.position)=any(needed),false) desc,
   coalesce(draft.auto_position(category.sport,p.position)=any(deep),false),f.rank,p.name,p.player_id limit 1;
  if found then return chosen; end if;
 end loop;
 return null;
end $$;
create function draft.auto_position(sp text, pos text) returns text language sql immutable set search_path='' as $$
 select case
 when sp='NBA' then case when pos like '%G%' then 'G' when pos like '%F%' or pos='C' then 'F' end
 when sp='MLB' then case when pos ~ '(SP|RP|^P$)' then 'P' when pos ~ '[OLCR]F' then 'OF'
 when pos ~ '(INF|IF|[123]B|SS|^C$)' then 'INF' end
 when sp='EPL' then left(pos,1)
 else pos end
$$;
revoke all on function draft.auto_position(text,text),draft.auto_candidate(uuid,uuid,jsonb) from public,anon,authenticated;

create or replace function draft.expire_due_picks(batch_size integer default 50) returns integer
language plpgsql security invoker set search_path='' as $$
declare d draft.drafts; slot draft.draft_picks; expired integer=0; stamp timestamptz; goals jsonb; chosen uuid;
begin
  if batch_size is null or batch_size<1 or batch_size>100 then raise exception 'Invalid timer batch size'; end if;
  for d in select * from draft.drafts where status='running' and (deadline_at<=clock_timestamp() or exists(
    select from draft.draft_picks p join draft.autodraft_settings a on a.draft_id=p.draft_id and a.owner_id=p.current_owner_id
    where p.draft_id=drafts.id and p.overall_pick_number=drafts.current_pick_number and a.enabled))
      order by deadline_at,id limit batch_size for update skip locked loop
    -- Same draft-row lock as owner commands. One advance per draft per run.
    stamp=clock_timestamp();
    if d.status<>'running' or d.deadline_at is null then continue; end if;
    select * into strict slot from draft.draft_picks
      where draft_id=d.id and overall_pick_number=d.current_pick_number;
    if slot.skipped_at is not null or exists(select 1 from draft.draft_selections where pick_id=slot.id and voided_at is null) then
      raise exception 'Inconsistent active timer slot';
    end if;
    select targets into goals from draft.autodraft_settings where draft_id=d.id and owner_id=slot.current_owner_id and enabled;
    if found then
      chosen:=draft.auto_candidate(d.id,slot.current_owner_id,goals);
      if chosen is null then raise exception 'No automatic candidate available'; end if;
      -- The normal selection guard, history and prospect triggers run here too.
      insert into draft.draft_selections(draft_id,pick_id,owner_id,player_id,sport,method)
       select d.id,slot.id,slot.current_owner_id,player_id,sport,'automatic'
       from draft.draft_pool_players where draft_id=d.id and player_id=chosen and eligible;
      if not found then raise exception 'Candidate unavailable'; end if;
      perform draft.check_minimums(d.id);
      perform draft.advance_clock(d.id);
      update draft.drafts set revision=revision+1 where id=d.id;
      expired:=expired+1;
      continue;
    end if;
    if d.deadline_at>stamp then continue; end if;
    update draft.draft_picks set skipped_at=stamp where id=slot.id;
    perform draft.advance_clock(d.id);
    update draft.drafts set revision=revision+1 where id=d.id;
    insert into draft.draft_events(draft_id,event_type,actor_user_id,payload)
      values(d.id,'timer_expire',null,jsonb_build_object('pick_id',slot.id,'pick_number',slot.overall_pick_number,
        'expired_deadline',d.deadline_at,'processed_at',stamp,'source','database_timer'));
    expired=expired+1;
  end loop;
  return expired;
end $$;
revoke all on function draft.expire_due_picks(integer) from public,anon,authenticated;
commit;
