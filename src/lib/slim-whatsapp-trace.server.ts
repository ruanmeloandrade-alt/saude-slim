import { AsyncLocalStorage } from "node:async_hooks";

export type InboundTrace = { workspaceId: string; sessionId: string; messageId: string; activityId: string; leadId: string };
export const inboundTrace = new AsyncLocalStorage<InboundTrace>();

export function recordOutboundReceipt(workspaceId: string, sessionId: string, outboundId?: string | null) {
  const trace = inboundTrace.getStore();
  if (trace) console.info("[whatsapp-route]", JSON.stringify({
    phase: "outbound_accepted", ...trace, outboundWorkspaceId: workspaceId, outboundSessionId: sessionId, outboundId,
  }));
}

type RouteDb = { from(table: string): any };
export async function readInboxRoute(db: RouteDb, workspaceId: string, sessionId: string,
  messageId: string, activityId: string | null) {
  if (!activityId) throw new Error("inbox_activity_missing");
  const receipt = await db.from("lead_activities").select("lead_id")
    .eq("id", activityId).eq("workspace_id", workspaceId).eq("type", "message_in")
    .contains("payload", { whatsapp_message_id: messageId, whatsapp_session_id: sessionId }).maybeSingle();
  if (receipt.error || !receipt.data?.lead_id) throw new Error("inbox_activity_scope_mismatch");
  const inboxLeadId: string = receipt.data.lead_id;
  let leadId = inboxLeadId;
  const visited = new Set<string>();
  while (!visited.has(leadId) && visited.size < 21) {
    visited.add(leadId);
    const lead = await db.from("leads").select("merged_into_id,status")
      .eq("workspace_id", workspaceId).eq("id", leadId).maybeSingle();
    if (lead.error || !lead.data) throw new Error("inbox_contact_unavailable");
    if (!lead.data.merged_into_id) {
      if (["archived", "deleted", "merged"].includes(lead.data.status)) throw new Error("inbox_contact_inactive");
      return { inboxLeadId, leadId };
    }
    leadId = lead.data.merged_into_id;
  }
  throw new Error("inbox_merge_chain_invalid");
}
