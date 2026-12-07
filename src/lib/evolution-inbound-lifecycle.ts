import type { supabaseAdmin } from "@/integrations/supabase/client.server";

export async function isFirstPersistedInbound(
  db: Pick<typeof supabaseAdmin, "from">,
  workspaceId: string,
  leadId: string,
  activityId: string | null,
): Promise<boolean> {
  if (!activityId) return false;
  const { data, error } = await db.from("lead_activities")
    .select("id")
    .eq("workspace_id", workspaceId)
    .eq("lead_id", leadId)
    .eq("type", "message_in")
    .order("occurred_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error || !data) throw new Error("Não foi possível identificar a primeira mensagem recebida.");
  return data.id === activityId;
}

export type EvolutionInboundDispatchStatus = "pending" | "dispatched" | "error";

export function shouldDispatchEvolutionInbound(input: {
  fromMe: boolean;
  activityExists: boolean;
  dispatchStatus: unknown;
  recoveryReviewHeld?: boolean;
}): boolean {
  if (input.fromMe || input.recoveryReviewHeld || input.dispatchStatus === "suppressed_recovery_review") return false;
  if (!input.activityExists) return true;
  return input.dispatchStatus !== "dispatched";
}

export function withEvolutionDispatchStatus(
  payload: Record<string, unknown>,
  status: EvolutionInboundDispatchStatus,
  error?: string,
): Record<string, unknown> {
  const next: Record<string, unknown> = {
    ...payload,
    inbound_dispatch_status: status,
    inbound_dispatch_updated_at: new Date().toISOString(),
  };
  if (status === "error") next.inbound_dispatch_error = error ?? "dispatch_error";
  else delete next.inbound_dispatch_error;
  if (status === "dispatched") next.inbound_dispatched_at = new Date().toISOString();
  return next;
}

/** Use only pairs explicitly supplied in provider message keys for this exact session. */
export async function findRecordedEvolutionAlternate(
  db: Pick<typeof supabaseAdmin, "from">,
  workspaceId: string,
  sessionId: string,
  lid: string,
): Promise<string | null> {
  if (!/^\d+(?::\d+)?@lid$/.test(lid)) return null;
  const pair = (ascending: boolean) => db.from("whatsapp_web_messages")
    .select("to_jid, alternate:raw->data->key->>remoteJidAlt")
    .eq("workspace_id", workspaceId)
    .eq("session_id", sessionId)
    .eq("remote_jid", lid)
    .eq("raw->data->key->>remoteJid", lid)
    .like("raw->data->key->>remoteJidAlt", "%@s.whatsapp.net")
    .not("to_jid", "is", null)
    .order("to_jid", { ascending })
    .limit(1)
    .maybeSingle();
  const [first, last] = await Promise.all([pair(true), pair(false)]);
  if (first.error || last.error) throw new Error("Falha ao consultar vínculo de identidade do WhatsApp.");
  const a = first.data;
  const b = last.data;
  if (!a?.to_jid || !b || a.to_jid !== b.to_jid || a.to_jid !== a.alternate || b.to_jid !== b.alternate) return null;
  return a.to_jid;
}
