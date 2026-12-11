import {createHash} from 'node:crypto';
import {LEAGUES,assertPoolConnections} from './player-pool-import.mjs';

export class RefreshError extends Error {}
const check=(ok,message)=>{if(!ok)throw new RefreshError(message);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const uuid=value=>typeof value==='string'&&/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const fields=['player_id','sport','name','position','professional_team','availability'];
const comparable=row=>fields.map(k=>row[k]);

// Privileged SQL administration only. No public RPC or owner privileges added.
export async function refreshDraftPool(db,target,importId,{approval}={}){
 check(uuid(target)&&uuid(importId),'Valid draft and import UUIDs required');
 check(approval===undefined||/^[a-f0-9]{64}$/.test(approval),'Valid preview approval hash required');
 const q=async(sql,args=[]) => (await db.query(sql,args)).rows;
 await q(approval?'begin':'begin isolation level repeatable read read only');
 try{
  await q("set local lock_timeout='10s'");await q("set local statement_timeout='120s'");
  if(approval){
   // Same ordering as prospect attachment; draft commands serialize on the draft row.
   await q('select pg_advisory_xact_lock(731943,1)');
  }
  const d=(await q('select * from draft.drafts where id=$1'+(approval?' for update':''),[target]))[0];
  check(d,'Draft not found');
  if(approval){
   const receipt=(await q("select payload from draft.draft_events where draft_id=$1 and event_type='admin_pool_refresh' and payload->>'approval_hash'=$2",[target,approval]))[0];
   if(receipt){
    check(receipt.payload.import_id===importId,'Approval belongs to a different import');
    await q('rollback');
    return {...receipt.payload.result,applied:true,already_applied:true,current_import_id:d.import_id,current_status:d.status};
   }
  }
  check(d.kind==='startup'&&d.status==='setup'&&d.current_pick_number===null&&d.deadline_at===null&&d.paused_remaining_seconds===null,'Only an unstarted startup draft without clock state can be refreshed');
  check(!(await q('select 1 from draft.draft_picks where draft_id=$1 limit 1',[target])).length,'Draft already has pick slots');
  check(!(await q('select 1 from draft.draft_selections where draft_id=$1 limit 1',[target])).length,'Draft has selection history');
  await assertPoolConnections(q);
  const imp=(await q('select * from draft.player_pool_imports where id=$1',[importId]))[0];
  check(imp?.status==='ready'&&imp.metadata?.validator==='fantrax-export-v1','A ready validated Fantrax snapshot is required');
  const previous=(await q('select metadata from draft.player_pool_imports where id=$1',[d.import_id]))[0];
  check(Number.isFinite(Date.parse(imp.metadata.completed_at))&&Date.parse(imp.metadata.completed_at)>=Date.parse(previous?.metadata?.completed_at),'Snapshot is older than the current pool or has no valid timestamp');
  const incoming=await q('select * from draft.player_pool_entries where import_id=$1 order by player_id',[importId]);
  for(const sport of Object.keys(LEAGUES)){
   const rows=incoming.filter(p=>p.sport===sport),meta=imp.metadata.sports?.[sport];
   check(rows.length>0&&rows.length===meta?.total&&meta.league_id===LEAGUES[sport]&&rows.every(p=>['free_agent','waivers'].includes(p.availability)),`${sport}: snapshot counts, eligibility or league mismatch`);
  }
  check(incoming.length===imp.metadata.total_players&&incoming.length>=d.rounds*d.participant_count,'Snapshot total mismatch or insufficient players');
  const pool=await q('select * from draft.draft_pool_players where draft_id=$1 order by player_id',[target]);
  const prospects=pool.filter(p=>p.prospect_catalog_id!==null),regular=pool.filter(p=>p.prospect_catalog_id===null);
  check(prospects.every(p=>p.import_id===null),'A prospect is bound to the old Fantrax snapshot; review its identity before refresh');
  const conflicts=await q(`select p.prospect_catalog_id,p.name prospect_name,e.player_id incoming_player_id,e.name incoming_name,e.sport
   from draft.draft_pool_players p join draft.player_pool_entries e on e.import_id=$2
   and (e.player_id=p.player_id or (e.sport=p.sport and draft.ranking_name_key(e.name)=draft.ranking_name_key(p.name)))
   where p.draft_id=$1 and p.prospect_catalog_id is not null order by p.prospect_catalog_id,e.player_id`,[target,importId]);
  const participants=await q('select * from draft.draft_participants where draft_id=$1 order by order_position',[target]);
  const rules=await q('select * from draft.draft_sport_rules where draft_id=$1 order by sport',[target]);
  check(participants.length===d.participant_count,'Participant count mismatch');
  const old=new Map(regular.map(p=>[p.player_id,p])),next=new Map(incoming.map(p=>[p.player_id,p]));
  const added=incoming.filter(p=>!old.has(p.player_id)).map(comparable);
  const removed=regular.filter(p=>!next.has(p.player_id)).map(comparable);
  const changed=incoming.filter(p=>old.has(p.player_id)&&(JSON.stringify(comparable(old.get(p.player_id)))!==JSON.stringify(comparable(p))||!old.get(p.player_id).eligible)).map(p=>({before:comparable(old.get(p.player_id)),after:comparable(p)}));
  const approvalHash=hash({version:1,d,participants,rules,pool,imp,incoming,conflicts});
  const result={draft_id:target,previous_import_id:d.import_id,import_id:importId,approval_hash:approvalHash,applied:false,already_applied:false,
   can_apply:conflicts.length===0,conflicts,prospects_preserved:prospects.length,regular_players:incoming.length,
   settings:{name:d.name,rounds:d.rounds,participant_count:d.participant_count,timer_seconds:d.pick_duration_seconds,participants,rules},
   change_fields:fields,added,removed,changed,counts:{added:added.length,removed:removed.length,changed:changed.length}};
  if(!approval){await q('rollback');return result;}
  check(approval===approvalHash,'Preview is stale; preview again before applying');
  check(!conflicts.length,'Prospect identity conflicts require review; no players changed');
  check(d.import_id!==importId,'This snapshot is already attached; no refresh needed');
  await q('delete from draft.draft_pool_players where draft_id=$1 and prospect_catalog_id is null',[target]);
  await q('update draft.drafts set import_id=$2,revision=revision+1 where id=$1',[target,importId]);
  await q(`insert into draft.draft_pool_players(draft_id,import_id,player_id,sport,name,position,professional_team,availability,eligible)
   select $1,import_id,player_id,sport,name,position,professional_team,availability,true from draft.player_pool_entries where import_id=$2`,[target,importId]);
  result.applied=true;
  await q("insert into draft.draft_events(draft_id,event_type,payload) values($1,'admin_pool_refresh',$2)",[target,JSON.stringify({approval_hash:approvalHash,import_id:importId,actor_scope:'Privileged SQL administrator; no authenticated owner asserted',result})]);
  await q('commit');return result;
 }catch(e){await q('rollback');throw e;}
}
