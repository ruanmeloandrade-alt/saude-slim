import {createServerFn} from '@tanstack/react-start';
import {z} from 'zod';
import {requireSupabaseAuth} from '@/integrations/supabase/auth-middleware';
import {requireActiveWorkspace} from '@/lib/workspace-resolver.server';

export type BotEvent={event_key:string;event_time:string;kind:'start'|'error'|'end';bot_name:string;detail:string};
export type HistoryCursor={time:string;key:string};
export const getInboxBotHistory=createServerFn({method:'POST'}).middleware([requireSupabaseAuth])
  .inputValidator((value:unknown)=>z.object({leadId:z.string().uuid(),workspaceId:z.string().uuid(),
    cursor:z.object({time:z.string().datetime({offset:true}),key:z.string().max(64)}).nullable()}).parse(value))
  .handler(async({context,data})=>{
    const db=context.supabase as any;
    const ws=await requireActiveWorkspace(db,context.userId,{createIfMissing:false});
    if(ws!==data.workspaceId)throw new Error('O workspace ativo mudou.');
    const result=await db.rpc('slim_inbox_bot_history',{p_workspace:ws,p_lead:data.leadId,
      p_before:data.cursor?.time??null,p_key:data.cursor?.key??null});
    if(result.error||!Array.isArray(result.data))throw new Error('Histórico de bots indisponível.');
    const rows:BotEvent[]=result.data.slice(0,40),last=rows.at(-1);
    return {rows,next:result.data.length>40&&last?{time:last.event_time,key:last.event_key}:null};
  });
