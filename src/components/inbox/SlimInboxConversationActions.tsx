import {Fragment} from 'react';
import {useMutation,useQueryClient} from '@tanstack/react-query';
import {useServerFn} from '@tanstack/react-start';
import {CheckCircle2,Clock3,RotateCcw,Trash2} from 'lucide-react';
import {toast} from 'sonner';
import {clearInboxCacheScope} from '@/lib/inbox-cache';
import {deleteInboxLead,setInboxConversationStatus} from '@/lib/slim-inbox-conversation.functions';
export function SlimInboxConversationActions({leadId,status,onClose}:{leadId:string;status?:string;onClose:()=>void}){
 const save=useServerFn(setInboxConversationStatus),client=useQueryClient();
 const mutation=useMutation({mutationFn:(status:'aberta'|'aguardando'|'fechada')=>save({data:{leadId,status}}),onSuccess:()=>{for(const key of ['inbox','slim-funnel-detail','slim-funnel-contact'])void client.invalidateQueries({queryKey:[key]});toast.success('Estado da conversa atualizado.');onClose();},onError:()=>toast.error('Não foi possível atualizar a conversa. Tente novamente.')});
 const remove=useServerFn(deleteInboxLead);
 const deletion=useMutation({
   mutationFn:()=>remove({data:{leadId}}),
   onSuccess:async(scope)=>{
     toast.success('Lead excluído.');
     try { await clearInboxCacheScope(scope); }
     finally { window.location.assign('/inbox/leads'); }
   },
   onError:()=>toast.error('Não foi possível excluir este lead.'),
 });
 const deleteButton=<button type="button" disabled={deletion.isPending||mutation.isPending}
   onClick={()=>{if(window.confirm('Excluir este lead do Inbox e do funil deste workspace? As automações dele serão encerradas.'))deletion.mutate();}}
   className="w-full flex items-center gap-2 px-3 py-2 text-xs text-red-400 hover:bg-white/5 disabled:opacity-40">
   <Trash2 className="h-3.5 w-3.5"/>{deletion.isPending?'Excluindo…':'Excluir lead'}</button>;
 const actions=[{status:'aguardando' as const,label:'Marcar como aguardando',Icon:Clock3,hide:status==='aguardando'},{status:'fechada' as const,label:'Fechar conversa',Icon:CheckCircle2,hide:status==='resolvido'},{status:'aberta' as const,label:'Reabrir conversa',Icon:RotateCcw,hide:status!=='resolvido'&&status!=='aguardando'}];
 return <>{actions.filter(a=>!a.hide).map(({status,label,Icon})=><Fragment key={status}><button type="button" key={status} disabled={mutation.isPending||deletion.isPending} onClick={()=>mutation.mutate(status)} className="w-full flex items-center gap-2 px-3 py-2 text-xs hover:bg-white/5 disabled:opacity-40"><Icon className="h-3.5 w-3.5 text-primary"/>{label}</button>{status==='fechada'&&deleteButton}</Fragment>)}{status==='resolvido'&&deleteButton}</>;
}
