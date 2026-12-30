begin;
-- The existing draft_state projection remains the authority for all board fields.
create function public.draft_sync(target uuid, known_revision bigint, previous_turn integer,
  previous_owner uuid, was_commissioner boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  d draft.drafts;
  viewer uuid;
  commissioner boolean;
  queue_version bigint;
  result jsonb;
  changed jsonb;
begin
  perform draft.require_member(target);
  select * into strict d from draft.drafts where id=target;
  select owner_id into viewer from draft.owner_accounts where auth_user_id=auth.uid();
  select exists(select from draft.league_roles where auth_user_id=auth.uid() and role='commissioner')
    into commissioner;
  select version into queue_version from draft.private_queues where draft_id=target and owner_id=viewer;
  if previous_owner is distinct from viewer or was_commissioner is distinct from commissioner then
    known_revision:=null;
  end if;
  if known_revision=d.revision then
    return jsonb_build_object('sync','clock','draft_id',target,'revision',d.revision,
      'server_time',statement_timestamp(),'queue_version',coalesce(queue_version,0));
  end if;

  result:=public.draft_state(target) || jsonb_build_object('queue_version',coalesce(queue_version,0));
  -- Only one normal turn can advance by one in one revision. Makeup picks,
  -- pauses, undo, setup changes, skipped revisions and completion get full state.
  if known_revision=d.revision-1 and previous_turn>0 and d.status='running'
      and d.current_pick_number=previous_turn+1 then
    changed:=result->'picks'->(previous_turn-1);
    if (changed->>'pick_number')::integer=previous_turn
        and coalesce(changed->>'selection_id',changed->>'skipped_at') is not null then
      return (result-'picks') || jsonb_build_object('sync','turn','changed_pick',changed);
    end if;
  end if;
  return result;
end $$;
revoke all on function public.draft_sync(uuid,bigint,integer,uuid,boolean) from public,anon;
grant execute on function public.draft_sync(uuid,bigint,integer,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
