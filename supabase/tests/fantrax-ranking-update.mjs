import {createHash} from 'node:crypto';
export class RankingUpdateError extends Error {}
const check=(ok,text)=>{if(!ok)throw new RankingUpdateError(text);};
export async function updateRankings(db,target,{approval}={}){
 check(/^[a-f0-9-]{36}$/.test(target),'Draft UUID required');
 check(approval===undefined||/^[a-f0-9]{64}$/.test(approval),'Approval hash required');
 const q=async(s,p=[])=>(await db.query(s,p)).rows,version='fantrax-20261210';
 await q(approval?'begin':'begin isolation level repeatable read read only');
 try{
  await q("set local lock_timeout='10s'");await q("set local statement_timeout='120s'");
  const d=(await q('select * from draft.drafts where id=$1'+(approval?' for update':''),[target]))[0];check(d,'Draft not found');
  if(approval){
   const prior=(await q("select payload from draft.draft_events where draft_id=$1 and event_type='admin_ranking_update' and payload->>'approval_hash'=$2",[target,approval]))[0];
   if(prior){await q('rollback');return {...prior.payload,already_applied:true,current_status:d.status};}
  }
  check(d.status==='setup'&&d.kind==='startup'&&d.current_pick_number===null&&d.deadline_at===null&&d.paused_remaining_seconds===null,'Only an unstarted startup draft can receive rankings');
  check(!(await q('select 1 from draft.draft_picks where draft_id=$1 limit 1',[target])).length,'Existing pick slots prevent ranking changes');
  const existing=await q('select * from draft.draft_ranking_versions where draft_id=$1',[target]);
  const ranks=await q('select * from draft.fantrax_rankings where version=$1 order by sport,external_player_id',[version]);check(ranks.length===17202,'Ranking migration is missing or incomplete');
  const pool=await q(`select p.*,s.league_id,s.external_player_id,f.rank from draft.draft_pool_players p
   left join draft.player_pool_entries e on e.import_id=p.import_id and e.player_id=p.player_id
   left join draft.player_source_ids s on s.id=e.source_id and s.provider='fantrax'
   left join draft.fantrax_rankings f on f.version=$2 and f.sport=p.sport::text and f.league_id=s.league_id and f.external_player_id=s.external_player_id
   where p.draft_id=$1 order by p.player_id`,[target,version]);
  const regular=pool.filter(p=>p.prospect_catalog_id===null),unmatched=regular.filter(p=>p.rank===null).map(p=>({player_id:p.player_id,name:p.name,sport:p.sport}));
  const hash=createHash('sha256').update(JSON.stringify({d,existing,pool,ranks})).digest('hex');
  const sports=['NFL','MLB','NBA','EPL','PGA'].map(sport=>({sport,players:regular.filter(p=>p.sport===sport).length,matched:regular.filter(p=>p.sport===sport&&p.rank!==null).length}));
  const plan={draft_id:target,version,approval_hash:hash,applied:false,already_applied:false,can_apply:regular.length>0&&!unmatched.length&&sports.every(s=>s.players>0),sports,unmatched,prospects_alphabetical:pool.length-regular.length,timer_seconds:d.pick_duration_seconds,rounds:d.rounds,participant_count:d.participant_count};
  if(!approval){await q('rollback');return plan;}
  check(hash===approval,'Preview changed; preview again');check(plan.can_apply,'Unmatched players or missing sports; refresh the draft pool first');check(!existing.length,'This draft already has a ranking version');
  await q('insert into draft.draft_ranking_versions(draft_id,version) values($1,$2)',[target,version]);
  await q('update draft.drafts set revision=revision+1 where id=$1',[target]);
  plan.applied=true;
  await q("insert into draft.draft_events(draft_id,event_type,payload) values($1,'admin_ranking_update',$2)",[target,JSON.stringify({...plan,actor_scope:'Privileged SQL administrator; no authenticated owner asserted'})]);
  await q('commit');return plan;
 }catch(e){await q('rollback');throw e;}
}
