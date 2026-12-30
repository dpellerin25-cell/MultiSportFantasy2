import {parseCSV,sources,version} from '../rankings/build-fantrax-migration.mjs';
import {PGlite} from '@electric-sql/pglite';
import {readFile,readdir} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {randomUUID as uuid} from 'node:crypto';
import {attachProspects} from './startup-prospect-attachment.mjs';
const db=await PGlite.create(),q=async(s,p=[])=>(await db.query(s,p)).rows;
try{
 await db.exec("create role anon;create role authenticated;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;");
 const dir=new URL('../migrations/',import.meta.url);for(const f of (await readdir(dir)).filter(f=>f.endsWith('.sql')).sort())await db.exec(await readFile(new URL(f,dir),'utf8'));

 const slugs='jack brendan ryan jacob john doug hatch billy tucker chris nik'.split(' ');
 const users=slugs.map(()=>uuid()), admin=users[5];
 const owners=[];
 for(const [i,slug] of slugs.entries()){
  await q('insert into draft.owners(slug,display_name) values($1,$1) on conflict do nothing',[slug]);
  owners.push((await q('select id from draft.owners where slug=$1',[slug]))[0].id);
  await q('insert into auth.users values($1)',[users[i]]);
  await q('insert into draft.owner_accounts values($1,$2)',[users[i],owners[i]]);
 }
 await q("insert into draft.league_roles values($1,'commissioner')",[admin]);
 await q("update draft.season_settings set owner_slugs=$1,placement_points=array[100,90,80,70,60,50,40,30,20,10,0] where championship_year=2027",[[...slugs].sort()]);
 const imp=(await q("insert into draft.player_pool_imports(checksum,schema_version,completed_at) values(repeat('c',64),1,now()) returning id"))[0].id;
 const id=(await q("insert into draft.drafts(name,kind,championship_year,rounds,participant_count,import_id,pick_duration_seconds) values('Disposable simulation','startup',2027,80,11,$1,60) returning id",[imp]))[0].id;
 const manual=[];
 for(const [sport,[league]] of Object.entries(sources)){
  const rows=parseCSV(await readFile(new URL('../rankings/'+version+'/'+sport+'.csv',import.meta.url),'utf8'))
   .sort((a,b)=>Number(b.FPts)-Number(a.FPts)).map(r=>({id:uuid(),name:r.Player,pos:r.Position,ext:r.ID.slice(1,-1)}));
  manual.push(rows);
  await q("insert into draft.players(id,name,position,sport) select id,name,pos,$2 from jsonb_to_recordset($1) r(id uuid,name text,pos text)",[JSON.stringify(rows),sport]);
  await q("insert into draft.player_source_ids(player_id,provider,league_id,external_player_id) select id,'fantrax',$2,ext from jsonb_to_recordset($1) r(id uuid,ext text)",[JSON.stringify(rows),league]);
 }
 await q("insert into draft.player_pool_entries select $1,p.id,s.id,p.sport,p.name,p.position,null,'free_agent' from draft.players p join draft.player_source_ids s on s.player_id=p.id",[imp]);
 await q("update draft.player_pool_imports set status='ready' where id=$1",[imp]);
 await q("insert into draft.draft_pool_players(draft_id,import_id,player_id,sport,name,position,availability,eligible) select $1,import_id,player_id,sport,name,position,availability,true from draft.player_pool_entries where import_id=$2",[id,imp]);
 await q("insert into draft.draft_ranking_versions values($1,$2)",[id,version]);
 const preview=await attachProspects(db,id);
 assert.equal((await attachProspects(db,id,{approval:preview.approval_hash})).added,89);
 async function rpc(user,sql,params=[]){
  await q("select set_config('request.jwt.claim.sub',$1,false)",[user]);
  await db.exec('set role authenticated');
  try{return (await q(sql,params))[0]?.r;}finally{await db.exec('reset role');}
 }
 const rev=async()=>Number((await q('select revision from draft.drafts where id=$1',[id]))[0].revision);
 const cmd=async(action,args={},actor=admin,v)=>rpc(actor,'select draft.command($1,$2,$3,$4,$5) r',[id,uuid(),v??await rev(),action,args]);
 await cmd('set_order',{owners});
 const goals={NFL:16,MLB:23,NBA:14,EPL:17,PGA:10};
 const config=async(user,on,g=goals)=>rpc(user,'select public.configure_autodraft($1,$2,$3,$4,$5)',[id,owners[1],on,g,await rev()]);
 const queue=(user,ids=null,v=null)=>rpc(user,'select public.my_draft_queue($1,$2,$3) r',[id,ids,v]);
 const prospect=(await q("select player_id from draft.prospect_catalog where sport='EPL' order by id limit 1"))[0].player_id;
 const first=manual[0][0].id;
 await queue(users[1],[first,prospect,manual[1][12].id],0);
 await assert.rejects(queue(users[1],[],0),/Queue changed/);
 await assert.rejects(queue(users[1],[first,first],1),/Invalid queue/);
 assert.deepEqual((await queue(admin)).players,[]);
 await assert.rejects(rpc(admin,'select * from draft.private_queues'),/permission denied/);
 await assert.rejects(config(users[1],true),/Commissioner/);
 await assert.rejects(config(admin,true,{...goals,NFL:1}),/Invalid sport/);
 await config(admin,true);
 await assert.rejects(config(users[0],false,null),/own team/);
 await cmd('start');
 await db.exec('analyze draft.draft_pool_players; analyze draft.fantrax_rankings; analyze draft.player_pool_entries; analyze draft.player_source_ids; analyze draft.draft_picks;');
 const slots=await q('select * from draft.draft_picks order by overall_pick_number');
 assert.equal(slots.length,880);
 const tick=async()=>{await q("select set_config('request.jwt.claim.sub','',false)");return (await q('select draft.expire_due_picks() n'))[0].n;};
 await cmd('pick',{pick_id:slots[0].id,player_id:first},users[0]);
 await cmd('pause');assert.equal(await tick(),0);
 await config(users[1],false,null);
 await cmd('resume');assert.equal(await tick(),0);
 await config(admin,true);
 const before=await rev();
 console.log('PASS queue privacy, stale writes, targets, pause and manual takeover');
 const taken=new Set([first]);
 for(let i=1;i<880;i++){
  if(i%110===0)console.log('Completed',i/11,'rounds');
  const slot=slots[i],owner=owners.indexOf(slot.current_owner_id);
  if(owner===1){
   assert.equal(await tick(),1);
   const [{player_id}]=await q("select player_id from draft.draft_selections where pick_id=$1 and method='automatic'",[slot.id]);
   if(i===1){
    assert.equal(player_id,prospect);
    await assert.rejects(cmd('pick',{pick_id:slot.id,player_id:manual[1][1].id},users[1],before),/revision|stale|changed/i);
   }
   if(slot.round===2)assert.equal(player_id,manual[1][12].id);
   taken.add(player_id);
  }else{
   const list=manual[i%5];
   const player=list.find(p=>!taken.has(p.id));
   await cmd('pick',{pick_id:slot.id,player_id:player.id},users[owner]);
   taken.add(player.id);
  }
 }
 assert.equal(taken.size,880);
 const board=await rpc(admin,'select public.draft_state($1) r',[id]);
 assert.equal(board.picks.filter(p=>p.automatic).length,80);
 assert.equal(board.picks.filter(p=>p.selection_id).length,880);
 assert.equal(board.autodraft[0].enabled,true);
 assert.deepEqual(Object.fromEntries((await q("select sport,count(*)::int n from draft.draft_selections where method='automatic' group by sport")).map(r=>[r.sport,r.n])),goals);
 assert.equal((await q("select count(*)::int n from draft.draft_events where event_type='selection' and payload->'selection'->>'method'='automatic'"))[0].n,80);
 const backups=await q('select terminal,completed_rounds from backup.draft_checkpoints where draft_id=$1 order by revision',[id]);
 assert.equal(backups.at(-1).terminal,true);
 assert.equal(backups.length,81);
 assert.equal((await q("select jsonb_array_length(payload->'draft_selections') n from backup.draft_checkpoints where terminal"))[0].n,880);
 assert.equal(new Set(backups.flatMap(b=>b.completed_rounds)).size,80);
 console.log('PASS',board.status,'880 unique picks, 800 manual, 80 automatic, queue priority, sport targets, history,',backups.length,'checkpoints including terminal');
}catch(e){console.error(e.message,e.where,e.stack?.split('\n').slice(-3));process.exitCode=1;}finally{await db.close();}

