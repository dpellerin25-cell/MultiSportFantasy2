import test from 'node:test';
import assert from 'node:assert/strict';
import {announcementFor,audioPreferences,cueFor,turnInfo,selectionCue,clipNames,milestoneFor,nextCue} from '../src/lib/turn-alerts.ts';
import {readFileSync} from 'node:fs';
test('room announcements follow live transitions only, including repeated pauses',()=>{
 const states=['setup','running','running','paused','paused','running','paused','running','completed'].map(status=>at(3,60,{status,draft_id:'one'}));
 assert.deepEqual(states.map((s,i)=>announcementFor(states[i-1],s)),[null,'start',null,'pause',null,'resume','pause','resume',null]);
 assert.equal(announcementFor(null,states[1]),null);
 assert.equal(announcementFor({...states[3],fresh:false},states[1]),null);
 assert.equal(announcementFor(states[1],{...states[3],fresh:false}),null);
 assert.equal(announcementFor(states[0],{...states[1],draftId:'two'}),null);
});
test('each sound has a playable PCM asset',()=>{
 for(const name of clipNames){
   const data=readFileSync(new URL('../public/draft-audio/'+name+'.wav',import.meta.url));
   assert.equal(data.toString('ascii',8,12),'WAVE');
   assert.equal(data.readUInt16LE(20),1);
   assert.equal(data.readUInt32LE(40),data.length-44);
   assert.ok(data.length>4400);
   assert.ok(data.subarray(44).some(byte=>byte!==0));
 }
});
test('shot clock sounds exactly once at each second from 10 to 1',()=>{
 const heard=new Set();
 const ticks=[];
 for(let i=11;i>=0;i--)for(let j=0;j<4;j++)if(cueFor(at(6,i),heard)==='tick')ticks.push(i);
 assert.deepEqual(ticks,[10,9,8,7,6,5,4,3,2,1]);
});
test('sound defaults on and respects saved mute and volume',()=>{
 for(const raw of [null,'bad','{}']) assert.deepEqual(audioPreferences(raw),{on:true,volume:100});
 for(const prefs of [{on:false,volume:45},{on:true,volume:0},{on:true,volume:79}])
   assert.deepEqual(audioPreferences(JSON.stringify(prefs)),prefs);
});
const fixture={
 current_pick_number:3,status:'running',kind:'startup',viewer_owner_id:'a',
 participants:['a','b','c'].map(owner_id=>({owner_id,display_name:owner_id})),
 picks:['a','b','c','c','b','a','a','b','c'].map((owner_id,i)=>({owner_id,pick_number:i+1,pick_id:String(i+1)}))
};
const at=(pick,seconds=60,extra={},fresh=true)=>turnInfo({...fixture,current_pick_number:pick,...extra},seconds,fresh);
function milestonePair(n,viewer_owner_id='b',automatic=false){
 const pick={pick_id:String(n),pick_number:n,owner_id:'a'};
 const state={...fixture,draft_id:'draft',viewer_owner_id,current_pick_number:n,picks:[pick],
   deadline_at:'2027-01-01T17:01:00Z'};
 const picks=Array(n).fill({...pick,selection_id:'past'});
 picks[n-1]={...pick,selection_id:'new',automatic,selected_at:'2027-01-01T17:01:02Z'};
 if(n<880)picks.push({owner_id:'b',pick_id:String(n+1),pick_number:n+1});
 return [turnInfo(state,1,true),turnInfo({...state,picks,status:n===880?'completed':'running',
   current_pick_number:n===880?null:n+1},n===880?null:60,true)];
}
test('all 880 startup slots trigger exactly the twelve requested milestones for every viewer',()=>{
 // Keys are the picks just confirmed, advancing the clock to the next slot.
 const targets=new Map([[419,'cough'],[440,'halfway'],[880,'finale']]);
 for(const n of [69,169,269,369,469,569,669,769,869])targets.set(n-1,'nice');
 for(let n=1;n<=880;n++){
   for(const viewer of ['a','b','c']){
     const [before,now]=milestonePair(n,viewer,viewer==='b');
     assert.equal(milestoneFor(before,now),targets.get(n)??null);
   }
 }
 const [before,now]=milestonePair(68);
 assert.equal(milestoneFor(null,now),null);
 assert.equal(milestoneFor(now,now),null);
 assert.equal(milestoneFor(before,before),null);
 assert.equal(milestoneFor(before,{...now,fresh:false}),null);
 assert.equal(milestoneFor({...before,state:{...before.state,kind:'rookie'}},now),null);
 const wav=readFileSync(new URL('../public/draft-audio/nice.wav',import.meta.url));
 assert.equal(wav.readUInt32LE(40)/wav.readUInt32LE(28),2);
});
test('milestones wait for results and personal alerts, yield to countdown, and play after completion',()=>{
 const heard=new Set();
 const [before,now]=milestonePair(419,'b',true);
 assert.equal(selectionCue(before,now),'timeout');
 assert.equal(nextCue(now,heard,true,'cough'),null);
 assert.equal(nextCue(now,heard,false,'cough'),'turn');
 assert.equal(nextCue(now,heard,true,'cough'),null);
 assert.equal(nextCue(now,heard,false,'cough'),'cough');
 assert.equal(now.current.pick_number,420);
 assert.equal(milestoneFor(before,now),'cough');
 assert.equal(milestoneFor(...milestonePair(420)),null);
 const [previous,niceTurn]=milestonePair(68);
 const fresh=new Set();
 const nice=milestoneFor(previous,niceTurn);
 assert.equal(nextCue(niceTurn,fresh,false,nice),'turn');
 assert.equal(nextCue(niceTurn,fresh,true,nice),null);
 assert.equal(nextCue(niceTurn,fresh,false,nice),'nice');
 assert.equal(milestoneFor(...milestonePair(69)),null);
 assert.equal(nextCue(at(5),heard,false,'nice'),'deck');
 assert.equal(nextCue(at(6,15),heard,true,null),'warning');
 assert.equal(nextCue(at(6,10),heard,true,null),'tick');
 assert.equal(nextCue(at(6,9,{status:'paused'}),heard,false,'nice'),null);
 const [last,end]=milestonePair(880);
 assert.equal(selectionCue(last,end),'saved');
 assert.equal(nextCue(end,heard,true,'finale'),null);
 assert.equal(nextCue(end,heard,false,'finale'),'finale');
});
test('personalized snake turns and upcoming five',()=>{
 assert.equal(at(3).upcoming.length,5);
 assert.equal(at(3).color,'blue');
 assert.equal(at(4).color,'purple');
 assert.equal(at(5).color,'yellow');
 assert.match(at(5).title,/NEXT/);
 assert.match(at(6).nextLabel,/7 · Back-to-back/);
 assert.match(at(6).title,/1:00/);
 assert.equal(at(6,16).color,'green');
 assert.equal(at(6,15).color,'orange');
 assert.equal(at(6,5).color,'red');
 assert.equal(at(6,0).manual,false);
});
test('one alert per threshold, including consecutive picks and pause/resume',()=>{
 const heard=new Set();
 const events=[at(5),at(5),at(6),at(6,59),at(6,15),at(6,15,{status:'paused'}),at(6,14),
 ...[5,5,4,3,2,1,0].map(n=>at(6,n)),at(7)];
 assert.deepEqual(events.map(x=>cueFor(x,heard)).filter(Boolean),['deck','turn','warning','tick','tick','tick','tick','tick','turn']);
});
test('everyone hears warnings and ticks while early alerts remain personal',()=>{
 for(const viewer_owner_id of ['a','b','c']){
  const heard=new Set();
  const cues=[60,15,14,10,10,9,8,7,6,5,4,3,2,1,0].map(n=>cueFor(at(5,n,{viewer_owner_id}),heard));
  assert.equal(cues[0],viewer_owner_id==='a'?'deck':viewer_owner_id==='b'?'turn':null);
  assert.deepEqual(cues.slice(1).filter(Boolean),['warning',...Array(10).fill('tick')]);
 }
});
test('silence on early unrelated turns, paused, offline, setup and expired turns',()=>{
 for(const s of [at(3,55),at(6,2,{status:'paused'}),at(6,2,{},false),at(6,null,{status:'setup'}),at(6,30,{autodraft:[{owner_id:'a',enabled:true}]}),at(6,0)])
  assert.equal(cueFor(s,new Set()),null);
});
test('everyone hears the confirmed outcome regardless of their own autodraft settings',()=>{
 const s={draft_id:'one',deadline_at:'2027-01-01T17:01:00Z'};
 const prior=at(6,0,s);
 const result=(changes={},extra={})=>at(7,60,{...s,picks:fixture.picks.map(p=>p.pick_number===6?
 {...p,automatic:true,selection_id:'new',selected_at:'2027-01-01T17:01:02Z',...changes}:p),...extra});
 const auto={autodraft:[{owner_id:'a',enabled:true}]};
 assert.equal(selectionCue(prior,prior),null);
 assert.equal(selectionCue(prior,result()),'timeout');
 assert.equal(selectionCue(prior,result({automatic:false})),'saved');
 assert.equal(selectionCue(prior,result({selected_at:'2027-01-01T17:00:59Z'})),'saved');
 assert.equal(selectionCue(at(6,0,{...s,...auto}),result({},auto)),'saved');
 for(const viewer_owner_id of ['b','c']){
  const listener={viewer_owner_id,autodraft:[{owner_id:viewer_owner_id,enabled:true}]};
  const before=at(6,0,{...s,...listener});
  assert.equal(selectionCue(before,result({},listener)),'timeout');
  assert.equal(selectionCue(before,result({automatic:false},listener)),'saved');
  assert.equal(selectionCue(before,result({selected_at:'2027-01-01T17:00:59Z'},listener)),'saved');
 }
 assert.equal(selectionCue(result(),result()),null);
 assert.equal(selectionCue(null,result()),null);
});
