"use client";

import { useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { DraftCandidate, DraftState } from "@/lib/draft-model";

type Queue = {
  owner_id: string;
  version: number;
  players: DraftCandidate[];
};
const defaults: Record<string, number> = { NFL: 16, MLB: 23, NBA: 14, EPL: 17, PGA: 10 };
const action = "rounded-lg bg-blue-50 px-3 py-2 font-semibold text-blue-900 disabled:opacity-40";
const primary = "rounded-lg bg-blue-800 px-4 py-2 font-semibold text-white disabled:opacity-40";

export function useDraftQueue(client: SupabaseClient, state: DraftState | null, refresh: number) {
  const active = state?.kind === "startup" && !!state.autodraft && ["setup","running","paused"].includes(state.status);
  const target = state?.draft_id, owner = state?.viewer_owner_id;
  const [snapshot, setSnapshot] = useState<(Queue & { draft: string }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const current = snapshot && snapshot.draft === target && snapshot.owner_id === owner ? snapshot : null;

  useEffect(() => {
    if (!active || !target || !owner) return;
    let cancelled = false;
    async function load() {
      const {data, error} = await client.rpc("my_draft_queue", {target});
      if (cancelled) return;
      if (error || data?.owner_id !== owner) {
        setError("Could not load your private queue.");
        return;
      }
      setSnapshot(old => old && old.draft === target && old.owner_id === owner && old.version > data.version
        ? old : {...data, draft: target});
    }
    void load();
    return () => { cancelled = true; };
  }, [active, client, target, owner, state?.queue_version, refresh, reload]);

  async function save(ids: string[]) {
    if (!current || busy) return;
    setBusy(true);
    const {data, error} = await client.rpc("my_draft_queue", {target, ids, expected_version: current.version});
    if (error || data?.owner_id !== owner) {
      setError("Queue update unconfirmed. Check the latest order before retrying.");
      setReload(n => n+1);
    } else {
      setSnapshot({...data, draft: target});
      setError("");
    }
    setBusy(false);
  }
  const picked = new Set(state?.picks.map(p => p.player_id));
  const players = (current?.players ?? []).filter(p => !picked.has(p.player_id));
  return { active, players, ids: players.map(p => p.player_id), ready: !!current && !busy, save, error,
    reload: () => { setError(""); setReload(n => n+1); } };
}

type Props = {
  state: DraftState;
  client: SupabaseClient;
  queue: ReturnType<typeof useDraftQueue>;
  canSelect: boolean;
  onSelect: (player: DraftCandidate) => void;
  fresh: boolean;
  refresh: () => void;
};

export function AutodraftControls({state,client,queue,fresh,refresh,canSelect,onSelect}: Props) {
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const team = state.participants.find(p => p.owner_id === selected) ?? state.participants[0];
  const mine = state.autodraft?.find(a => a.owner_id === state.viewer_owner_id);
  const config = state.autodraft?.find(a => a.owner_id === team?.owner_id);
  const disabled = busy || !fresh;
  async function update(owner: string, enabled: boolean, goals: Record<string,number> | null) {
    setBusy(true);
    const {error} = await client.rpc("configure_autodraft", {
      target: state.draft_id, team: owner, turn_on: enabled, goals, expected_revision: state.revision
    });
    setMessage(error ? "Update unconfirmed. Check the refreshed settings and try again." : "Autodraft settings saved.");
    refresh();
    setBusy(false);
  }
  function move(from: number, to: number) {
    const ids = [...queue.ids];
    const [id] = ids.splice(from,1);
    if (to >= 0) ids.splice(to,0,id);
    void queue.save(ids);
  }
  const locked = !fresh || !queue.ready;
  return <section className="mb-4 space-y-3 rounded-2xl border border-blue-100 bg-white p-4 text-sm shadow-sm">
    {state.viewer_owner_id && <>
      <div className="flex flex-wrap items-center gap-3">
        <strong>{mine?.enabled ? "Autodraft on" : "Manual drafting"}</strong>
        {mine?.enabled ? <button className={primary} disabled={disabled}
          onClick={() => update(mine.owner_id,false,null)}>Resume manual drafting</button>
          : <button className={primary} disabled={disabled}
            onClick={() => update(state.viewer_owner_id!,true,mine?.targets ?? defaults)}>Turn on autodraft</button>}
        <span className="text-slate-600">Only you can see your queue. Adding players leaves your draft mode unchanged.</span>
      </div>
      {mine?.enabled ? <Targets personal key={JSON.stringify(mine)} rounds={state.rounds}
        enabled initial={mine.targets} disabled={disabled}
        save={(_,goals)=>update(mine.owner_id,true,goals)} />
        : <p>If time runs out, autodraft makes just that pick. Your next turn stays manual. Turning on autodraft lets it pick on every turn without waiting for the deadline.</p>}
      <details>
        <summary className="cursor-pointer font-semibold text-blue-800">My private queue ({queue.players.length}/500)</summary>
        <p className="my-2">Use + Queue next to a player. Autodraft follows your queue in order, then uses sport targets and rankings. When every remaining pick is needed for starters, it skips bench players and prospects to fill open slots.</p>
        <button className={action} onClick={queue.reload}>Refresh queue</button>
        <ol className="max-h-72 divide-y divide-blue-100 overflow-auto">
          {queue.players.map((p,i) => <li key={p.player_id} className="flex flex-wrap items-center gap-2 py-2">
            <div className="mr-auto flex max-w-full items-center gap-2">
              <span>{i+1}. {p.player_name} · {p.sport}{p.position && " · "+p.position}</span>
              <button type="button" className={primary} disabled={locked || busy || !canSelect}
                aria-label={`Select ${p.player_name} from queue`} onClick={() => onSelect(p)}>Select</button>
            </div>
            <button className={action} disabled={locked || !i} onClick={() => move(i,0)}>Top</button>
            <button className={action} disabled={locked || !i} onClick={() => move(i,i-1)}>Up</button>
            <button className={action} disabled={locked || i===queue.ids.length-1} onClick={() => move(i,i+1)}>Down</button>
            <button className={action} disabled={locked} onClick={() => move(i,-1)}>Remove</button>
          </li>)}
        </ol>
      </details>
      {queue.error && <p role="alert">{queue.error}</p>}
    </>}
    {state.viewer_is_commissioner && team && <details>
      <summary className="cursor-pointer font-semibold text-blue-800">Commissioner · Autodraft ({state.autodraft?.filter(a=>a.enabled).length} enabled)</summary>
      <label className="my-3 block">Owner <select className="rounded-lg border p-2" value={team.owner_id}
        onChange={e=>{setSelected(e.target.value);setMessage("");}}>
        {state.participants.map(p=><option key={p.owner_id} value={p.owner_id}>{p.display_name}
          {state.autodraft?.some(a=>a.owner_id===p.owner_id && a.enabled) ? " · Auto" : " · Manual"}</option>)}
      </select></label>
      <Targets key={team.owner_id+JSON.stringify(config)} rounds={state.rounds}
        enabled={config?.enabled ?? false} initial={config?.targets ?? defaults} disabled={disabled}
        save={(on,goals)=>update(team.owner_id,on,goals)} />
    </details>}
    {message && <p role="status">{message}</p>}
  </section>;
}

function Targets({rounds,enabled,initial,disabled,save,personal=false}: {
  personal?:boolean;
  rounds:number; enabled:boolean; initial:Record<string,number>; disabled:boolean;
  save:(on:boolean,goals:Record<string,number>)=>void;
}) {
  const [goals,setGoals] = useState(initial);
  const [on,setOn] = useState(enabled);
  const total = Object.values(goals).reduce((a,b)=>a+b,0);
  return <form className="space-y-3" onSubmit={e=>{e.preventDefault();save(on,on ? goals : initial);}}>
    {personal ? <strong>My sport targets</strong> :
      <label><input type="checkbox" checked={on} onChange={e=>setOn(e.target.checked)} /> Enable autodraft for this owner</label>}
    <p>Automatic picks run on the next timer check while the draft is running. Queue preferences and starting lineup needs can override sport targets.</p>
    {on && <>
    <div className="flex flex-wrap gap-3">{Object.entries(goals).map(([sport,value])=>
      <label key={sport}>{sport}<input className="ml-2 w-16 rounded-lg border p-2" type="number" min={0} max={rounds} required
        value={Number.isNaN(value) ? "" : value} onChange={e=>setGoals({...goals,[sport]:e.target.valueAsNumber})}/></label>)}</div>
    <span className="mr-3">Targets total {Number.isNaN(total) ? "—" : total} / {rounds}</span>
    </>}
    <button className={primary} disabled={disabled || (on && total!==rounds)}
      >{personal ? "Save my sport targets" : "Save owner settings"}</button>
  </form>;
}
