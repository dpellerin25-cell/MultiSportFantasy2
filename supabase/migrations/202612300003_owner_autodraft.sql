begin;
create or replace function public.configure_autodraft(target uuid, team uuid, turn_on boolean, goals jsonb, expected_revision bigint)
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
   and not (turn_on is true and exists(select from draft.owner_accounts where auth_user_id=auth.uid() and owner_id=team))
   then raise exception 'Commissioner or own team required'; end if;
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

-- Both callers hold the draft lock and validate the running turn. Only the
-- callers advance revision, once per successful command or timer transaction.
create function draft.place_auto_pick(slot draft.draft_picks) returns uuid
language plpgsql set search_path='' as $$
declare goals jsonb; chosen uuid; placed uuid;
begin
 select targets into goals from draft.autodraft_settings
  where draft_id=slot.draft_id and owner_id=slot.current_owner_id;
 chosen:=draft.auto_candidate(slot.draft_id,slot.current_owner_id,
  coalesce(goals,'{"NFL":16,"MLB":23,"NBA":14,"EPL":17,"PGA":10}'::jsonb));
 if chosen is null then raise exception 'No automatic candidate available'; end if;
 insert into draft.draft_selections(draft_id,pick_id,owner_id,player_id,sport,method)
  select slot.draft_id,slot.id,slot.current_owner_id,p.player_id,p.sport,'automatic'
  from draft.draft_pool_players p where p.draft_id=slot.draft_id and p.player_id=chosen and p.eligible
  returning id into strict placed;
 perform draft.check_minimums(slot.draft_id);
 perform draft.advance_clock(slot.draft_id);
 return placed;
end $$;
revoke all on function draft.place_auto_pick(draft.draft_picks) from public,anon,authenticated;

-- Keep the existing command's authorization, deadline checks, replay and audit.
do $$
declare def text; patched text;
begin
 def:=pg_get_functiondef('draft.command(uuid,uuid,bigint,text,jsonb)'::regprocedure);
 patched:=replace(def,'if action=''expire'' then',$f$if action='expire' and d.kind='startup' then
      selection_id:=draft.place_auto_pick(slot);
    elsif action='expire' then$f$);
 if patched=def then raise exception 'Missing expiry branch'; end if;
 execute patched;
end $$;

create or replace function draft.expire_due_picks(batch_size integer default 50) returns integer
language plpgsql security invoker set search_path='' as $$
declare d draft.drafts; slot draft.draft_picks; expired integer=0; stamp timestamptz; automatic boolean;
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
    select exists(select from draft.autodraft_settings where draft_id=d.id and owner_id=slot.current_owner_id and enabled)
      into automatic;
    if automatic or (d.kind='startup' and d.deadline_at<=stamp) then
      perform draft.place_auto_pick(slot);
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
