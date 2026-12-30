// Run only from Codespaces with the approved project and Doug's own credentials.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {createClient} from '@supabase/supabase-js';
import {PROJECT,connectionConfig} from './hosted-validation.mjs';
import {verifyTimeoutTurn} from './timeout-turn.mjs';
const timeoutMode=process.argv[2]==='--timeout';

const source='9a7fe493-18e6-4283-90dd-71ca4639a2de';
const target=randomUUID(), label='Disposable autodraft rehearsal '+target;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const env=process.env;
let db,client,stage='project and credentials',created=false,seen=-1;
const sql=async(text,args=[]) => (await db.query(text,args)).rows;
const snapshot=async()=> (await sql("select status,revision,import_id,current_pick_number from draft.drafts where id=$1",[source]))[0];
async function rpc(name,params={}){
  const {data,error}=await client.rpc(name,{...params,target});
  if(error)throw error;
  return data;
}
const state=()=>rpc('draft_state');
const command=async(action,args={})=>rpc('draft_command',{action,args,request_id:randomUUID(),expected_revision:(await state()).revision});
const enable=async team=>rpc('configure_autodraft',{team,turn_on:true,expected_revision:(await state()).revision,
  goals:{NFL:16,MLB:23,NBA:14,EPL:17,PGA:10}});
async function checkTurn(index,team,expected){
  stage='timer selection '+(index+1);
  const end=Date.now()+(timeoutMode?95000:35000);
  while(Date.now()<end){
    await sleep(750);
    const [row]=await sql('select revision,current_pick_number from draft.drafts where id=$1',[target]);
    if(row.current_pick_number===index+1)continue;
    assert.equal(row.current_pick_number,index+2);
    stage='Realtime and board '+(index+1);
    if(seen<Number(row.revision))continue;
    const pick=(await state()).picks[index];
    assert.equal(pick.owner_id,team);
    assert.equal(pick.automatic,true);
    if(expected)assert.equal(pick.player_id,expected);
    else assert.equal(pick.sport,'MLB');
    console.log('PASS',index+1,expected?'queue':'fallback',pick.player_name,pick.sport,'and Realtime revision',seen);
    return;
  }
  throw Error('Timeout');
}
async function cancel(){
  const rows=await sql("update draft.drafts set status='cancelled',current_pick_number=null,deadline_at=null,paused_remaining_seconds=null,revision=revision+1 where id=$1 and name=$2 and id<>$3 and status in ('setup','running','paused') returning id",[target,label,source]);
  assert.equal(rows.length,1);
  created=false;
  console.log('Cancelled rehearsal',target);
}
try{
  assert.equal(process.argv.length,timeoutMode?3:2);
  assert.equal(env.DRAFT_TEST_CONFIRM,PROJECT);
  assert.notEqual(target,source);
  for(const key of ['DRAFT_TEST_PUBLISHABLE_KEY','DRAFT_TEST_DOUG_EMAIL','DRAFT_TEST_DOUG_PASSWORD'])assert.ok(env[key]?.trim(),key);
  db=new pg.Client(connectionConfig(env.DRAFT_TEST_DATABASE_URL));
  stage='database connection';await db.connect();
  stage='preflight';
  const before=await snapshot();
  assert.equal(before.status,'setup');
  if(timeoutMode)assert.ok((await sql("select to_regprocedure('draft.place_auto_pick(draft.draft_picks)') as installed"))[0].installed);
  assert.equal((await sql("select 1 from cron.job where jobname='multisport-draft-expiry' and schedule='5 seconds' and active and command like '%draft.expire_due_picks(50)%'")).length,1);
  assert.equal((await sql("select 1 from draft.drafts where status='running' or (name like 'Disposable autodraft rehearsal %' and status in ('setup','paused'))")).length,0);
  stage='Doug login';
  client=createClient('https://'+PROJECT+'.supabase.co',env.DRAFT_TEST_PUBLISHABLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data,error}=await client.auth.signInWithPassword({email:env.DRAFT_TEST_DOUG_EMAIL,password:env.DRAFT_TEST_DOUG_PASSWORD});
  if(error)throw error;
  await client.realtime.setAuth(data.session.access_token);
  const owners=await sql("select o.id,o.slug from draft.draft_participants p join draft.owners o on o.id=p.owner_id where p.draft_id=$1 and o.active order by (o.slug='doug') desc,p.order_position",[source]);
  assert.equal(owners.length,11);assert.equal(owners[0].slug,'doug');
  assert.equal((await sql("select 1 from draft.owner_accounts a join draft.league_roles r using(auth_user_id) where a.auth_user_id=$1 and a.owner_id=$2 and r.role='commissioner'",[data.user.id,owners[0].id])).length,1);
  stage='creating isolated draft';
  console.log('Rehearsal ID',target);
  await db.query('begin');
  await sql("insert into draft.drafts(id,name,kind,championship_year,rounds,participant_count,import_id,pick_duration_seconds) select $1,$2,'startup',2027,80,11,import_id,60 from draft.drafts where id=$3 and status='setup'",[target,label,source]);
  await sql('insert into draft.draft_ranking_versions select $1,version from draft.draft_ranking_versions where draft_id=$2',[target,source]);
  await sql('insert into draft.draft_pool_players(draft_id,import_id,player_id,sport,name,position,professional_team,availability,eligible) select $1,import_id,player_id,sport,name,position,professional_team,availability,true from draft.draft_pool_players where draft_id=$2 and eligible and prospect_catalog_id is null',[target,source]);
  await db.query('commit');created=true;
  stage='fixture setup';
  const order=owners.map(o=>o.id);
  if(timeoutMode)order.push(order.shift());
  await command('set_order',{owners:order});
  const [{player_id}]=await sql("select player_id from draft.draft_pool_players where draft_id=$1 and sport='NFL' order by name,player_id limit 1",[target]);
  await rpc('my_draft_queue',{ids:[player_id],expected_version:0});
  stage='Realtime subscription';
  const channel=client.channel('autodraft-'+target).on('postgres_changes',{event:'UPDATE',schema:'draft',table:'live_updates',filter:'draft_id=eq.'+target},msg=>{seen=Math.max(seen,Number(msg.new.revision));});
  await new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>reject(Error('Subscription timeout')),15000);
    channel.subscribe(status=>{if(status==='SUBSCRIBED'){clearTimeout(timeout);resolve();}});
  });
  if(timeoutMode){
    stage='timeout setup';
    const players=(await sql("select player_id from draft.draft_pool_players where draft_id=$1 and sport='NBA' order by player_id limit 11",[target])).map(p=>p.player_id);
    await command('start');
    await verifyTimeoutTurn({state,command,team:owners[0].id,queued:player_id,players,checkTurn,sleep});
    await command('pause');
    stage='timeout history';
    const history=await sql("select s.method from draft.draft_selections s join draft.draft_picks p on p.id=s.pick_id where s.draft_id=$1 and p.overall_pick_number in (11,12) and s.voided_at is null order by p.overall_pick_number",[target]);
    assert.deepEqual(history.map(r=>r.method),['automatic','owner']);
  }else{
  stage='pause protection';
  await command('start');await command('pause');
  await enable(owners[0].id);
  const paused=await state();
  await sleep(7000);
  const after=await state();
  assert.equal(after.status,'paused');assert.equal(after.revision,paused.revision);
  assert.ok(!after.picks.some(p=>p.selection_id));
  console.log('PASS paused with autodraft enabled');
  await command('resume');
  await checkTurn(0,owners[0].id,player_id);
  await enable(owners[1].id);
  await checkTurn(1,owners[1].id);
  stage='manual takeover and history';
  await command('pause');
  await rpc('configure_autodraft',{team:owners[0].id,turn_on:false,goals:null,expected_revision:(await state()).revision});
  assert.ok(!(await state()).autodraft.find(a=>a.owner_id===owners[0].id).enabled);
  }
  assert.equal((await sql("select 1 from draft.draft_events where draft_id=$1 and event_type='selection' and payload->'selection'->>'method'='automatic'",[target])).length,timeoutMode?1:2);
  await cancel();
  stage='backup checkpoints and startup protection';
  const checkpoints=await sql("select terminal,jsonb_array_length(payload->'draft_selections') as picks from backup.draft_checkpoints where draft_id=$1 order by revision",[target]);
  assert.equal(checkpoints.at(-1)?.terminal,true);assert.equal(checkpoints.at(-1).picks,timeoutMode?12:2);
  if(timeoutMode)assert.ok(checkpoints.some(c=>!c.terminal && c.picks===11));
  assert.deepEqual(await snapshot(),before);
  console.log('PASS manual takeover, history, unchanged startup revision and',checkpoints.length,'database checkpoints');
  console.log('Check R2 receipts separately for',target);
}catch(e){
  console.error('FAIL',stage,/^[A-Z0-9_]+$/.test(e.code??'')?e.code:'Check settings or assertion');
  process.exitCode=1;
}finally{
  if(created)try{await cancel();}catch{console.error('Check rehearsal cleanup immediately:',target);process.exitCode=1;}
  if(client)await client.removeAllChannels();
  if(db)await db.end().catch(()=>{});
}
