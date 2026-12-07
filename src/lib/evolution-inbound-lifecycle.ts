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
