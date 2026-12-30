import type { DraftState, Pick } from "./draft-model";

type Update = DraftState & { sync?: "clock" | "turn"; changed_pick?: Pick };

// A null result asks the caller to discard the cache and fetch a complete board.
export function mergeDraftUpdate(previous: DraftState | null, update: Update): DraftState | null {
  if (!update.sync) return Array.isArray(update.picks) ? update : null;
  if (!previous || previous.draft_id !== update.draft_id) return null;
  if (update.sync === "clock") {
    if (previous.revision !== update.revision) return null;
    return { ...previous, server_time: update.server_time, queue_version: update.queue_version };
  }
  const { sync, changed_pick: pick, ...state } = update;
  if (sync !== "turn" || !pick || previous.status !== "running" || state.status !== "running" ||
      previous.revision + 1 !== state.revision || previous.current_pick_number !== pick.pick_number ||
      state.current_pick_number !== pick.pick_number + 1 ||
      previous.picks[pick.pick_number - 1]?.pick_id !== pick.pick_id) return null;
  const picks = previous.picks.slice();
  picks[pick.pick_number - 1] = pick;
  return { ...state, picks };
}
