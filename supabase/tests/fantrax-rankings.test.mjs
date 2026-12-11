import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {loadRankings,parseCSV} from '../rankings/build-fantrax-migration.mjs';
import {attachProspects} from './startup-prospect-attachment.mjs';
import {updateRankings} from './fantrax-ranking-update.mjs';
const db=await PGlite.create(),q=async(s,p=[])=>(await db.query(s,p)).rows;
try{
 assert.equal(parseCSV('ID,Player,FPts\r\n"*x*","Name, ""quoted""",-1.5')[0].Player,'Name, "quoted"');
 await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
 const dir=new URL('../migrations/',import.meta.url);for(const f of (await readdir(dir)).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL(f,dir),'utf8'));
 const csv=await loadRankings();
 for(const s of csv){
  const rows=await q('select external_player_id,points::text,rank from draft.fantrax_rankings where sport=$1',[s.sport]);assert.equal(rows.length,s.players.length);
  const lookup=new Map(rows.map(r=>[r.external_player_id,r]));
  const sorted=[...s.players].sort((a,b)=>Number(b.points)-Number(a.points));let rank=0,prev=null;
  for(let i=0;i<sorted.length;i++){const p=sorted[i];if(Number(p.points)!==prev)rank=i+1;prev=Number(p.points);assert.equal(lookup.get(p.id).rank,rank);assert.equal(Number(lookup.get(p.id).points),Number(p.points));}
 }
 assert.equal((await q('select count(*)::int n from draft.player_ranking_snapshot'))[0].n,2058);
 console.log('PASS all 17,202 CSV point values and ranks, ties/zeros/negatives, historical rankings preserved');
 const user=randomUUID();await q('insert into auth.users values($1)',[user]);await q("insert into draft.owner_accounts select $1,id from draft.owners where slug='doug'",[user]);await q("select set_config('request.jwt.claim.sub',$1,false)",[user]);
 const imp=(await q("insert into draft.player_pool_imports(checksum,schema_version) values(repeat('f',64),1) returning id"))[0].id;
 const id=(await q("insert into draft.drafts(name,kind,championship_year,rounds,participant_count,pick_duration_seconds,import_id) values('Ranking test','startup',2027,80,2,60,$1) returning id",[imp]))[0].id;
 await q("insert into draft.draft_participants select $1,id,row_number() over(order by slug) from draft.owners where slug in ('doug','brendan')",[id]);
 const seeded=[];
 for(const s of csv){
  const sorted=[...s.players].sort((a,b)=>Number(b.points)-Number(a.points));
  for(const p of [...sorted.slice(0,12),...sorted.slice(-2)]){
   const pid=(await q('insert into draft.players(sport,name) values($1,$2) returning id',[s.sport,p.name]))[0].id;
   const sid=(await q("insert into draft.player_source_ids(player_id,provider,league_id,external_player_id) values($1,'fantrax',$2,$3) returning id",[pid,s.league,p.id]))[0].id;
   await q("insert into draft.player_pool_entries values($1,$2,$3,$4,$5,'F/C','Fixture Team','free_agent')",[imp,pid,sid,s.sport,p.name]);
   seeded.push({pid,sport:s.sport});
  }
 }
 await q("update draft.player_pool_imports set status='ready',completed_at=now() where id=$1",[imp]);
 await q("insert into draft.draft_pool_players(draft_id,import_id,player_id,sport,name,position,professional_team,availability,eligible) select $1,import_id,player_id,sport,name,position,professional_team,availability,true from draft.player_pool_entries where import_id=$2",[id,imp]);
 const a=await attachProspects(db,id);await attachProspects(db,id,{approval:a.approval_hash});
 const state=async()=>({d:await q('select * from draft.drafts where id=$1',[id]),pool:await q('select * from draft.draft_pool_players where draft_id=$1 order by player_id',[id]),events:await q('select * from draft.draft_events where draft_id=$1 order by id',[id])});
 const before=await state(),p=await updateRankings(db,id);assert.equal(p.can_apply,true);assert.equal(p.prospects_alphabetical,89);assert.deepEqual(await state(),before);
 await assert.rejects(()=>updateRankings(db,id,{approval:'0'.repeat(64)}),/Preview changed/);
 await db.exec("alter table draft.draft_events add constraint reject_ranks check(event_type<>'admin_ranking_update') not valid");
 await assert.rejects(()=>updateRankings(db,id,{approval:p.approval_hash}),/reject_ranks/);assert.deepEqual(await state(),before);assert.equal((await q('select * from draft.draft_ranking_versions')).length,0);
 await db.exec('alter table draft.draft_events drop constraint reject_ranks');
 await updateRankings(db,id,{approval:p.approval_hash});const after=await state();assert.deepEqual(after.pool,before.pool);
 const strip=({revision,...d})=>d;assert.deepEqual(strip(after.d[0]),strip(before.d[0]));
 assert.equal((await updateRankings(db,id,{approval:p.approval_hash})).already_applied,true);assert.deepEqual(await state(),after);
 console.log('PASS read-only preview, stale hash, atomic rollback, retry, unchanged player details and draft settings');
 const page=async(sport=null,cursor=null,size=5,position=null)=>(await q("select public.draft_available_players($1,$2,'',$3,$4,$5) r",[id,sport,cursor,size,position]))[0].r;
 for(const [sport,name] of [['NFL','Jahmyr Gibbs'],['MLB','Pete Crow-Armstrong'],['NBA','Victor Wembanyama'],['EPL','Florian Wirtz'],['PGA','Scottie Scheffler']]){
  const first=(await page(sport)).players[0];assert.equal(first.player_name,name);assert.equal(first.source_rank,1);assert.equal(first.position,'F/C');assert.equal(first.professional_team,'Fixture Team');assert.equal(first.availability_status,'free_agent');assert.ok(!('points' in first)&&!('fantasy_points' in first));
 }
 let cursor=null,all=[];do{const p=await page(null,cursor);all.push(...p.players);cursor=p.next_cursor;}while(cursor);
 assert.equal(all.length,seeded.length);assert.equal(new Set(all.map(p=>p.player_id)).size,all.length);
 assert.deepEqual(all.slice(0,5).map(p=>p.sport),['EPL','MLB','NBA','NFL','PGA']);
 assert.equal((await page('NBA',null,100,'F')).players.length,14);
 const prospects=(await page('Prospects',null,100)).players;assert.equal(prospects.length,89);assert.ok(prospects.every(p=>p.source_rank===null&&p.is_prospect));
 const sorted=(await q('select player_id from draft.draft_pool_players where draft_id=$1 and prospect_catalog_id is not null order by lower(name),player_id',[id])).map(p=>p.player_id);assert.deepEqual(prospects.map(p=>p.player_id),sorted);
 await db.exec('set role authenticated');assert.equal((await page('NFL')).players[0].source_rank,1);await assert.rejects(()=>q('select * from draft.fantrax_rankings'),/permission denied/);await db.exec('reset role');
 await q("select set_config('request.jwt.claim.sub',$1,false)",[randomUUID()]);await assert.rejects(()=>page(),/access denied/);
 await db.exec('set role anon');await assert.rejects(()=>page(),/permission denied/);await db.exec('reset role');
 await q("update draft.drafts set status='cancelled' where id=$1",[id]);await assert.rejects(()=>updateRankings(db,id),/unstarted/);
 console.log('PASS ID-based top players, cross-sport rank order, pagination, position filters, alphabetical prospects, no point fields, member-only access and started/status guard');
}finally{await db.close();}
