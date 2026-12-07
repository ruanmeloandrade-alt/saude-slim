import { whatsappIdentityFromJid } from "./whatsapp-identity";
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

const pairs = new Map<string, { numberJid: string | null; expires: number }>();
const PAIR_TTL = 6 * 60 * 60 * 1000;
const MAX_PAIRS = 4096;
const isLid = (value: unknown): value is string => typeof value === "string" && /^\d+(?::\d+)?@lid$/.test(value);

export function rememberEvolutionPair(workspace: string, session: string, primary: unknown, alternate: unknown) {
  const lid = isLid(primary) ? primary : isLid(alternate) ? alternate : null;
  const pn = whatsappIdentityFromJid(lid === primary ? alternate : primary);
  if (!lid || pn?.kind !== "direct") return;
  const key = JSON.stringify([workspace, session, lid]);
  const prev = pairs.get(key);
  const now = Date.now();
  const canonical = pn.digits + "@s.whatsapp.net";
  const conflict = prev && prev.expires > now && prev.numberJid !== canonical;
  pairs.delete(key);
  if (pairs.size >= MAX_PAIRS) {
    const oldest = pairs.keys().next().value;
    if (oldest !== undefined) pairs.delete(oldest);
  }
  pairs.set(key, { numberJid: conflict ? null : canonical, expires: now + PAIR_TTL });
}

export async function findRecordedEvolutionAlternate(
  db: Pick<typeof supabaseAdmin, "from">,
  workspace: string, session: string, lid: string, messageId?: string,
): Promise<{ alternate: string | null; originalStored: boolean }> {
  if (!isLid(lid)) return { alternate: null, originalStored: false };
  // Receipts with the same provider ID are indexed by (workspace_id, message_id).
  // Never scan unrelated conversations or transfer raw payloads.
  let originalStored = false;
  if (messageId) {
    const { data, error } = await db.from("whatsapp_web_messages")
      .select("primary:raw->data->key->>remoteJid, alternate:raw->data->key->>remoteJidAlt")
      .eq("workspace_id", workspace)
      .eq("session_id", session)
      .eq("message_id", messageId)
      .maybeSingle();
    if (error) throw new Error("Falha ao consultar vínculo de identidade do WhatsApp.");
    if (data && (data.primary === lid || data.alternate === lid)) {
      const other = data.primary === lid ? data.alternate : data.primary;
      if (whatsappIdentityFromJid(other)?.kind === "direct") {
        rememberEvolutionPair(workspace, session, lid, other);
        originalStored = true;
      }
    }
  }
  const key = JSON.stringify([workspace, session, lid]);
  const pair = pairs.get(key);
  if (pair && pair.expires <= Date.now()) pairs.delete(key);
  return { alternate: pairs.get(key)?.numberJid ?? null, originalStored };
}
