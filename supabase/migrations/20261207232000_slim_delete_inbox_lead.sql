create or replace function public.slim_delete_inbox_lead(p_workspace uuid, p_lead uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare actor uuid := auth.uid(); target public.leads%rowtype; deleted_at timestamptz := clock_timestamp();
begin
  if actor is null or not exists (
    select 1 from public.profiles p join public.workspaces w on w.id=p.current_workspace_id
    where p.id=actor and w.id=p_workspace and (w.owner_id=actor or exists (
      select 1 from public.workspace_members m where m.workspace_id=w.id and m.user_id=actor
      and m.role_type <> 'visualizador' and (m.access_expires_at is null or m.access_expires_at>now())
    ))
  ) then raise exception 'Sem permissão para excluir neste workspace.'; end if;
  select * into target from public.leads where id=p_lead and workspace_id=p_workspace for update;
  if not found or target.merged_into_id is not null or target.source='whatsapp_group'
    or coalesce(target.custom_data->>'technical_group_context','false')='true'
    then raise exception 'Contato individual indisponível.'; end if;
  if target.status='deleted' then return p_lead; end if;
  update public.salesbot_runs set status='finished', stopped_at=deleted_at, stopped_by=actor,
    finished_at=deleted_at, waiting_until=null,current_block_id=null
    where workspace_id=p_workspace and lead_id=p_lead and stopped_at is null
    and status in ('queued','pending','running','waiting','waiting_timer','waiting_message','paused');
  update public.leads set status='deleted',conversation_status='fechada',ai_paused=true,
    active_conversation_agent_id=null,source='inbox_deleted',updated_at=deleted_at,
    custom_data=coalesce(custom_data,'{}'::jsonb)||jsonb_build_object('inbox_deleted_at',deleted_at,'inbox_original_source',target.source)
    where workspace_id=p_workspace and id=p_lead;
  return p_lead;
end $$;
revoke all on function public.slim_delete_inbox_lead(uuid,uuid) from public,anon;
grant execute on function public.slim_delete_inbox_lead(uuid,uuid) to authenticated;
