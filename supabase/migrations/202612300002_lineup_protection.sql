begin;
-- Match the position tokens used by web/src/lib/draft-lineups.ts.
create function draft.lineup_tokens(sp text,pos text) returns text[]
language sql immutable set search_path='' as $$
 select case when sp='PGA' then array['GOLFER'] else
 regexp_split_to_array(upper(coalesce(pos,'')), '[,/;[:space:]]+') end
$$;

-- Hall deficiency: for every subset of slot groups, count required slots
-- minus distinct eligible players. Identical slots can be grouped since
-- including all of them maximizes the deficit without adding players.
-- A new player improves the maximum matching iff they cover EVERY
-- maximally deficient subset. The intersection of their neighbor slots
-- is sufficient here: maximum-deficit subsets are closed under intersection.
create function draft.lineup_needs(target uuid, team uuid)
returns table(sp text, missing integer, useful text[])
language sql stable set search_path='' as $$
 with slots(s,bit,n,tokens) as (values
 ('NFL',1,1,'QB'),('NFL',2,2,'RB'),('NFL',4,2,'WR'),('NFL',8,1,'TE'),
 ('NFL',16,2,'WR RB TE'),('NFL',32,1,'WR RB TE QB'),
 ('NBA',1,2,'PG SG G'),('NBA',2,2,'SF PF F C'),('NBA',4,4,'PG SG G SF PF F C'),
 ('MLB',1,4,'C 1B 2B 3B SS IF INF'),('MLB',2,3,'OF LF CF RF'),
 ('MLB',4,2,'C 1B 2B 3B SS IF INF OF LF CF RF DH UT UTIL'),('MLB',8,5,'SP RP P'),
 ('EPL',1,1,'GK G'),('EPL',2,3,'D DF DEF'),('EPL',4,3,'M MF MID'),
 ('EPL',8,2,'F FW FWD'),('EPL',16,2,'D DF DEF M MF MID F FW FWD'),
 ('PGA',1,6,'GOLFER')
 ), roster as materialized (
  select p.sport::text s,draft.lineup_tokens(p.sport::text,p.position) pos
  from draft.draft_selections a join draft.draft_pool_players p
   on p.draft_id=a.draft_id and p.player_id=a.player_id
  where a.draft_id=target and a.owner_id=team and a.voided_at is null and p.prospect_catalog_id is null
 ), subsets as (
  select s,mask,sum(n)::int required,string_to_array(string_agg(tokens,' '),' ') allowed
  from slots cross join generate_series(1,63) mask
  where (mask & bit)<>0 group by s,mask having bit_or(bit)=mask
 ), deficits as (
  select s,required-(select count(*)::int from roster r where r.s=b.s and r.pos && b.allowed) gap,
   allowed,mask from subsets b
 )
 select distinct on(s) s,greatest(gap,0),case when gap>0 then allowed else '{}'::text[] end
 from deficits order by s,gap desc,mask
$$;
revoke all on function draft.lineup_tokens(text,text),draft.lineup_needs(uuid,uuid) from public,anon,authenticated;

create or replace function draft.auto_candidate(target uuid, team uuid, goals jsonb) returns uuid
language plpgsql stable set search_path='' as $$
declare chosen uuid; category record; needed text[]; deep text[];
 gaps jsonb; remaining integer; reserve integer; useful text[]; strict_mode boolean;
begin
 select count(*) into remaining from draft.draft_picks p join draft.drafts d on d.id=p.draft_id
 where p.draft_id=target and p.current_owner_id=team and p.overall_pick_number>=d.current_pick_number
 and p.skipped_at is null and not exists(select from draft.draft_selections a where a.pick_id=p.id and a.voided_at is null);
 select sum(missing),jsonb_object_agg(sp,to_jsonb(g)) into reserve,gaps from draft.lineup_needs(target,team) g;

 -- Preserve queue order unless a bench pick would consume a reserved turn.
 -- On an already infeasible roster, fill as many holes as possible first.
 for pass in 1..2 loop
  strict_mode:=pass=1 and reserve>0;
  select p.player_id into chosen from draft.private_queues q
  cross join lateral unnest(q.player_ids) with ordinality i(id,n)
  join draft.draft_pool_players p on p.draft_id=target and p.player_id=i.id and p.eligible
  where q.draft_id=target and q.owner_id=team and not exists(
   select from draft.draft_selections s where s.draft_id=target and s.player_id=p.player_id and s.voided_at is null)
   and (not strict_mode or remaining>reserve or (p.prospect_catalog_id is null and
    (gaps->(p.sport::text)->'useful') ?| draft.lineup_tokens(p.sport::text,p.position)))
  order by i.n limit 1;
  if found then return chosen; end if;
  for category in
   select g.key sport, (gaps->g.key->>'missing')::int holes, g.value::int-count(s.id) budget
   from jsonb_each_text(goals) g left join draft.draft_selections s
    on s.draft_id=target and s.owner_id=team and s.voided_at is null and s.sport::text=g.key
   group by g.key,g.value order by count(s.id)>=g.value::int,
    (count(s.id)+1)::numeric/nullif(g.value::int,0),g.key
  loop
   if strict_mode and category.holes=0 and (remaining<=reserve or category.budget<=0) then continue; end if;
   useful:=array(select jsonb_array_elements_text(gaps->category.sport->'useful'));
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
   and (not strict_mode or category.holes=0 or draft.lineup_tokens(category.sport,p.position) && useful)
   and not exists(select from draft.draft_selections s where s.draft_id=target and s.player_id=p.player_id and s.voided_at is null)
  order by f.rank is null,coalesce(draft.auto_position(category.sport,p.position)=any(needed),false) desc,
   coalesce(draft.auto_position(category.sport,p.position)=any(deep),false),f.rank,p.name,p.player_id limit 1;
  if found then return chosen; end if;
 end loop;
 if not strict_mode then exit; end if;
 end loop;
 return null;
end $$;

commit;
