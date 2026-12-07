create or replace function public.slim_inbox_bot_history(
  p_workspace uuid, p_lead uuid, p_before timestamptz default null, p_key text default null
) returns table(event_key text, event_time timestamptz, kind text, bot_name text, detail text)
language sql stable security invoker set search_path='' as $$
  with runs as (
    select r.id,r.started_at,r.finished_at,r.stopped_at,r.status,r.last_error,
      coalesce(nullif(b.name,''),'Salesbot') as bot_name,
      coalesce(r.variables->>'trigger','') as trigger_kind
    from public.salesbot_runs r left join public.salesbots b on b.workspace_id=r.workspace_id and b.id=r.salesbot_id
    where r.workspace_id=p_workspace and r.lead_id=p_lead
      and exists(select 1 from public.profiles p where p.id=auth.uid() and p.current_workspace_id=p_workspace)
  ), failures as (
    select distinct on (r.id,l.block_id,l.message) r.id as run_id,l.id,l.created_at,l.message,r.bot_name
    from runs r join public.salesbot_run_logs l on l.salesbot_run_id=r.id and l.workspace_id=p_workspace
    where l.status='error'
    order by r.id,l.block_id,l.message,l.created_at,l.id
  ), events as (
    select 'a:'||r.id as k,r.started_at as t,'start' as kind,r.bot_name,
      case when r.trigger_kind='inbox-manual' then 'Iniciado manualmente' else 'Iniciado' end as detail from runs r
    union all
    select 'b:'||f.id,f.created_at,'error',f.bot_name,
      case when f.message ~* '(DDI|identidade WhatsApp ambígua)' then 'Falha no envio: telefone sem DDI confirmado.'
        when f.message ~* '(conect|sessão|session)' then 'Falha no envio: confira a conexão do WhatsApp deste atendimento.'
        when f.message ~* '(mídia|media|arquivo|storage|áudio)' then 'Falha ao processar o arquivo da mensagem.'
        when f.message ~* '(tempo limite|timeout|timed out)' then 'O serviço excedeu o tempo de resposta.'
        when f.message ~* '(conversa|lead).*(encontrad|indispon)' then 'O contato não foi localizado neste workspace.'
        when f.message ~* '(envio|send|provider|evolution)' then 'O WhatsApp não confirmou o envio.'
        else 'Falha na execução de um bloco. Consulte o registro do bot para os detalhes técnicos.' end
    from failures f
    union all
    select 'z:'||r.id,coalesce(r.stopped_at,r.finished_at),
      case when r.status='error' or exists(select 1 from failures f where f.run_id=r.id) then 'error' else 'end' end,r.bot_name,
      case when r.stopped_at is not null then 'Interrompido'
           when r.status='error' or exists(select 1 from failures f where f.run_id=r.id) then 'Encerrado com falha'
           else 'Concluído' end from runs r where coalesce(r.stopped_at,r.finished_at) is not null
  )
  select k,t,events.kind,events.bot_name,events.detail from events where t is not null
    and (p_before is null or (t,k)<(p_before,p_key))
    order by t desc,k desc limit 41;
$$;
revoke all on function public.slim_inbox_bot_history(uuid,uuid,timestamptz,text) from public,anon;
grant execute on function public.slim_inbox_bot_history(uuid,uuid,timestamptz,text) to authenticated;
