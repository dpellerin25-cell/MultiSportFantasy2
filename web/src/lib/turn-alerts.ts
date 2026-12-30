import type { DraftState } from "./draft-model";

export function audioPreferences(raw: string | null = null): {on:boolean;volume:number} {
  try {
    const saved = JSON.parse(raw ?? "null");
    if (typeof saved?.on === "boolean" && Number.isInteger(saved.volume) && saved.volume >= 0 && saved.volume <= 100)
      return {on:saved.on,volume:saved.volume};
  } catch { /* Use defaults for malformed preferences. */ }
  return {on:true,volume:100};
}

export function timeLabel(seconds: number | null) {
  return seconds === null ? "—" : Math.floor(seconds/60)+":"+String(seconds%60).padStart(2,"0");
}

export function turnInfo(s: DraftState, seconds: number | null, fresh: boolean) {
  const live = s.status==="running" && fresh;
  const open = s.picks.filter(p=>p.pick_number >= (s.current_pick_number ?? Infinity) && !p.selection_id && !p.skipped_at);
  const current = open[0]?.pick_number===s.current_pick_number ? open[0] : undefined;
  const name = (id?:string)=>s.participants.find(p=>p.owner_id===id)?.display_name ?? "Owner";
  const mine = !!current && current.owner_id===s.viewer_owner_id;
  const auto = !!s.autodraft?.some(a=>a.owner_id===s.viewer_owner_id && a.enabled);
  const distance = open.findIndex((p,i)=>i>0 && p.owner_id===s.viewer_owner_id);
  const next = open[distance];
  const timed = live && !!current && seconds!==null && seconds>0;
  const manual = timed && mine && !auto;
  const deck = timed && !mine && !auto && distance===1;
  const clock = timeLabel(seconds);
  let color="blue", headline=name(current?.owner_id)+" is on the clock", title="Pentagon Cup Draft";
  if (!fresh || s.status==="paused") {
    color="gray"; headline=fresh?"Draft paused":"Reconnecting…"; title=headline;
  } else if (!live || !current) {
    headline=s.status==="setup"?"Waiting for the commissioner to start":s.status==="completed"?"Draft complete":s.status==="cancelled"?"Draft cancelled":"Waiting for the next pick";
  } else if (seconds===0) {
    headline=s.kind==="startup"?"Time expired · Automatic pick pending":"Time expired"; color="gray";
  } else if (auto) {
    color="purple";headline=mine?"Your automatic pick is pending":"Autodraft enabled";title="Autodraft · Pentagon Cup";
  } else if (manual) {
    if(seconds<=5){color="red";headline="Make your pick!";title="🔴 PICK NOW · "+clock;}
    else if(seconds<=15){color="orange";headline="Your pick · Time running low";title="🟠 YOUR PICK · "+clock;}
    else {color="green";headline="You’re on the clock!";title="🟢 YOUR PICK · "+clock;}
  } else if(deck){color="yellow";headline="You’re on deck!";title="🟡 YOU’RE NEXT";}
  else if(!mine && distance===2){color="purple";headline="You’re 2 picks away";title="🟣 2 PICKS AWAY";}
  const nextLabel=next ? "Your next pick #"+next.pick_number+" · "+(distance===1?(mine?"Back-to-back":"Up next"):distance+" picks away")
    : current && s.viewer_owner_id ? "No further scheduled picks" : "";
  return {state:s,draftId:s.draft_id,status:s.status,fresh,current,mine,manual,deck,auto,clock,color,headline,title,nextLabel,name,upcoming:open.slice(0,5),seconds};
}
type Snapshot = Pick<ReturnType<typeof turnInfo>,"draftId"|"status"|"fresh">;
export type Announcement = "start"|"pause"|"resume";
export function announcementFor(before:Snapshot|null, now:Snapshot|null):Announcement|null {
  if (!before?.fresh || !now?.fresh || before.draftId!==now.draftId) return null;
  if (before.status==="running" && now.status==="paused") return "pause";
  if (now.status!=="running") return null;
  if (before.status==="setup") return "start";
  return before.status==="paused" ? "resume" : null;
}
export type Cue = "deck"|"turn"|"warning"|"tick"|"saved";
export function cueFor(info: ReturnType<typeof turnInfo>, heard: Set<string>): Cue | null {
  const {current,manual,deck,seconds}=info;
  if(!current || !info.fresh || info.status!=="running" || seconds===null || seconds<=0)return null;
  const key=current.pick_id+":";
  function once(id:string,cue:Cue){
    if(heard.has(key+id))return null;
    heard.add(key+id);
    return cue;
  }
  if(seconds<=15){
    heard.add(key+"turn");
    heard.add(key+"deck");
    if(seconds<=10){
      heard.add(key+"warning");
      return once(String(seconds),"tick");
    }
    return once("warning","warning");
  }
  if(deck)return once("deck","deck");
  return manual ? once("turn","turn") : null;
}

export const clipNames = ["start","pause","resume","turn","deck","warning","tick","saved","timeout"] as const;
export type Clip = typeof clipNames[number];

type Info = ReturnType<typeof turnInfo>;
export function selectionCue(before:Info|null, now:Info|null):"saved"|"timeout"|null {
  if (!before?.fresh || !now?.fresh || !before.current ||
      before.status!=="running" || before.draftId!==now.draftId ||
      before.state.viewer_owner_id!==now.state.viewer_owner_id) return null;
  const pick=now.state.picks[before.current.pick_number-1];
  if (!pick?.selection_id || pick.pick_id!==before.current.pick_id ||
      pick.owner_id!==before.current.owner_id) return null;
  if (!pick.automatic) return "saved";
  // The same database method handles enabled autodraft and one-off expirations.
  // Other owners may only see their own settings. Never use the listener's mode.
  const enabled=[before,now].some(info=>info.state.autodraft?.some(
    a=>a.owner_id===pick.owner_id && a.enabled));
  if (!enabled && before.state.kind==="startup" &&
      pick.selected_at && before.state.deadline_at &&
      Date.parse(pick.selected_at)>=Date.parse(before.state.deadline_at)) return "timeout";
  return "saved";
}
