import assert from 'node:assert/strict';

// Doug is last in round one and first in round two. Never call the timer
// worker here: only the scheduler should be able to advance the expired turn.
export async function verifyTimeoutTurn({state,command,team,queued,players,checkTurn,sleep}){
  assert.equal(players.length,11);
  const initial=await state();
  assert.equal(initial.status,'running');
  assert.equal(initial.current_pick_number,1);
  assert.equal(initial.picks[10].owner_id,team);
  assert.equal(initial.picks[11].owner_id,team);
  for(let i=0;i<10;i++){
    await command('assign',{pick_id:initial.picks[i].pick_id,player_id:players[i]});
  }
  const before=await state();
  assert.equal(before.current_pick_number,11);
  assert.ok(!before.autodraft.some(a=>a.owner_id===team && a.enabled));
  assert.equal(before.timer_seconds,60);
  console.log('Waiting for the 60-second deadline on rehearsal pick 11');
  await checkTurn(10,team,queued);
  const next=await state();
  assert.ok(Date.parse(next.picks[10].selected_at)>=Date.parse(before.deadline_at));
  assert.equal(next.picks[10].skipped_at,null);
  assert.ok(!next.autodraft.some(a=>a.owner_id===team && a.enabled));
  await sleep(7000);
  const waiting=await state();
  assert.equal(waiting.current_pick_number,12);
  assert.equal(waiting.picks[11].selection_id,null);
  await command('pick',{pick_id:waiting.picks[11].pick_id,player_id:players[10]});
  const after=await state();
  assert.equal(after.current_pick_number,13);
  assert.equal(after.picks[11].player_id,players[10]);
  assert.equal(after.picks[11].automatic,false);
  assert.equal(after.picks.filter(p=>p.automatic).length,1);
  assert.ok(!after.autodraft.some(a=>a.owner_id===team && a.enabled));
  console.log('PASS pick 11 expired once, pick 12 stayed manual and accepted Doug’s owner pick');
}
