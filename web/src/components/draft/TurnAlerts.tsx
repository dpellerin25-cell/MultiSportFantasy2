"use client";
import {useCallback,useEffect,useRef,useState} from "react";
import {announcementFor,audioPreferences,milestoneFor,nextCue,selectionCue,clipNames,timeLabel,type Clip,type Milestone,type turnInfo} from "@/lib/turn-alerts";
import "./turn-alerts.css";

type Info=ReturnType<typeof turnInfo>;
const key="pentagon.draft.audio.v1";
export function useTurnAudio(info:Info|null) {
  const ctx=useRef<AudioContext|null>(null);
  const previous=useRef<Info|null>(null);
  const milestone=useRef<Milestone|null>(null);
  const clips=useRef(new Map<Clip,Promise<AudioBuffer|null>>());
  const speech=useRef<{source:AudioBufferSourceNode;gain:GainNode}|null>(null);
  const stopSpeech=useCallback(()=>{
    const active=speech.current;
    speech.current=null;
    if(active?.source.buffer)active.source.stop();
  },[]);
  const heard=useRef(new Set<string>());
  const [prefs,setPrefs]=useState(()=>audioPreferences());
  const [blocked,setBlocked]=useState(true);
  const play=useCallback((cue:Clip,volume:number)=>{
    const audio=ctx.current, clip=clips.current.get(cue);
    if(!audio || audio.state!=="running" || !volume || !clip)return;
    stopSpeech();
    const source=audio.createBufferSource(), gain=audio.createGain();
    gain.gain.value=volume/100;
    speech.current={source,gain};
    const started=performance.now();
    source.onended=()=>{if(speech.current?.source===source)speech.current=null;};
    void clip.then(buffer=>{
      if(speech.current?.source!==source)return;
      if(!buffer || performance.now()-started>1500 || audio.state!=="running"){
        speech.current=null;
        return;
      }
      source.buffer=buffer;
      source.connect(gain).connect(audio.destination);
      source.start();
    });
  },[stopSpeech]);
  const unlock=useCallback(async()=>{
    try{
      const audio=ctx.current ??= new AudioContext();
      for(const name of clipNames){
        if(clips.current.has(name))continue;
        clips.current.set(name,fetch("/draft-audio/"+name+".wav")
          .then(response=>response.arrayBuffer())
          .then(bytes=>audio.decodeAudioData(bytes))
          .catch(()=>null));
      }
      if(audio.state!=="running")await audio.resume();
      setBlocked(audio.state!=="running");
      return audio.state==="running";
    }catch{setBlocked(true);return false;}
  },[]);
  useEffect(()=>{
    const cache=clips.current;
    const timer=setTimeout(()=>{
      try{
        const saved=audioPreferences(localStorage.getItem(key));
        setPrefs(saved);
        setBlocked(saved.on && ctx.current?.state!=="running");
      }catch{/* Sound still works without storage. */}
    },0);
    return ()=>{clearTimeout(timer);stopSpeech();cache.clear();void ctx.current?.close();ctx.current=null;};
  },[stopSpeech]);
  useEffect(()=>{
    if(!prefs.on)return;
    const enable=()=>{if(ctx.current?.state!=="running" || blocked)void unlock();};
    window.addEventListener("pointerdown",enable);
    window.addEventListener("keydown",enable);
    return ()=>{window.removeEventListener("pointerdown",enable);window.removeEventListener("keydown",enable);};
  },[prefs.on,blocked,unlock]);
  useEffect(()=>{
    const before=previous.current;
    previous.current=info;
    const audio=ctx.current;
    if(!info?.fresh || !prefs.on || !prefs.volume || blocked || audio?.state!=="running"){
      milestone.current=null;
      stopSpeech();
      return;
    }
    const event=announcementFor(before,info) ?? selectionCue(before,info);
    if(before?.status!==info.status || before?.draftId!==info.draftId){
      milestone.current=null;
      stopSpeech();
    }
    if(before?.current?.pick_id!==info.current?.pick_id || event){
      milestone.current=milestoneFor(before,info);
    }
    if(event)play(event,prefs.volume);
    // Defer nonurgent cues until the clip ends, then recheck the current turn.
    if(speech.current){
      speech.current.gain.gain.value=prefs.volume/100;
    }
    const cue=nextCue(info,heard.current,!!speech.current,milestone.current);
    if(cue){
      if(cue===milestone.current)milestone.current=null;
      play(cue,prefs.volume);
    }
  },[info,prefs,blocked,play,stopSpeech]);
  function save(on:boolean,volume:number){
    setPrefs({on,volume});
    try{localStorage.setItem(key,JSON.stringify({on,volume}));}catch{/* Session only. */}
    if(on && !prefs.on)void unlock();
  }
  return {prefs,blocked,save,test:async(cue:Clip)=>{if(await unlock())play(cue,prefs.volume);}};
}

export function ConfirmTime({seconds,paused}:{seconds:number|null;paused:boolean}){
  return <div className="pc-confirm" data-urgent={!paused && seconds!==null && seconds<=15}>
    {paused?"Draft paused":seconds===0?"Time expired":"Time remaining"} <strong>{timeLabel(seconds)}</strong>
  </div>;
}

export function TurnAlerts({info,audio,name,rounds,status}:{info:Info;audio:ReturnType<typeof useTurnAudio>;name:string;rounds:number;status:string}){
  const {current,clock,headline,color,title}=info;
  const {prefs,save}=audio;
  useEffect(()=>{
    const previous=document.title;
    document.title=title;
    return ()=>{document.title=previous;};
  },[title]);
  return <>
    <section className="pc-clock" data-tone={color} aria-label="Draft clock">
      <div><strong aria-live="polite">{headline}</strong>
      <div className="pc-meta">{current ? info.name(current.owner_id)+" · Round "+current.round+"/"+rounds+" · Pick #"+current.pick_number : name}</div></div>
      <div className="pc-time" role="timer">{clock}</div>
    </section>
    <section className="pc-strip" aria-label="Turn information">
      <div className="pc-summary">
        <div><b>{current?name:"Round — / "+rounds}</b>{info.nextLabel && <div>{info.nextLabel}</div>}</div>
        <div className="pc-audio">
          <div role="group" aria-label="Draft sound" className="flex gap-1 rounded-xl bg-blue-50 p-1 text-sm">
            {[true,false].map(on=>(
              <button key={String(on)} type="button" aria-pressed={prefs.on===on}
                className={`rounded-lg px-3 py-2 font-semibold ${prefs.on===on
                  ? "bg-blue-800 text-white shadow-sm" : "text-blue-900 hover:bg-blue-100"}`}
                onClick={()=>save(on,prefs.volume)}>
                {on ? "Sound on" : "Sound off"}
              </button>
            ))}
          </div>
          <label>Volume <input type="range" min="0" max="100" value={prefs.volume} onChange={e=>save(prefs.on,Number(e.target.value))}/> {prefs.volume}%</label>
          <button type="button" onClick={()=>audio.test("turn")}>Test sound</button>
        </div>
      </div>
      {prefs.on && audio.blocked && <p role="status">Click Test sound to activate audio in this tab.</p>}
      {current && <ol className="pc-next" aria-label="Current and upcoming picks">
        {info.upcoming.map((p,i)=><li key={p.pick_id} data-now={i===0}>
          <span>{i===0?(status==="paused"?"Paused":"On the clock"):i===1?"On deck":"Round "+p.round}</span>
          <b>#{p.pick_number} · {info.name(p.owner_id)}</b>
        </li>)}
      </ol>}
    </section>
  </>;
}
