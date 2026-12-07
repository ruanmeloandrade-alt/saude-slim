type ReconciliationMessage = {
  leadId: string;
  fromMe: boolean;
  session: string | null;
  providerId: string | null;
  text: string;
  time: string;
};

/** Existing provider IDs are authoritative. A legacy activity can cover only one
 * provider message and can cross a missing session only in a single-session thread. */
export function inboxBackfillMatcher() {
  const providers = new Set<string>();
  const legacy = new Map<string, number>();

  function identity(message: ReconciliationMessage, session: string | null) {
    return JSON.stringify([message.leadId, message.fromMe, session, message.providerId]);
  }

  function legacyKey(message: ReconciliationMessage, session: string | null) {
    return JSON.stringify([message.leadId, message.fromMe, session, message.text.trim(),
      Math.floor(Date.parse(message.time) / 60_000)]);
  }

  function remember(message: ReconciliationMessage) {
    if (message.providerId && !message.providerId.startsWith("local-")) {
      providers.add(identity(message, message.session));
    } else {
      const key = legacyKey(message, message.session);
      legacy.set(key, (legacy.get(key) ?? 0) + 1);
    }
  }

  function needsInsert(message: ReconciliationMessage, allowUnscoped: boolean) {
    const key = identity(message, message.session);
    if (providers.has(key) || (allowUnscoped && providers.has(identity(message, null)))) return false;
    providers.add(key);
    const scopes = allowUnscoped && message.session ? [message.session, null] : [message.session];
    for (const session of scopes) {
      const fallback = legacyKey(message, session);
      const count = legacy.get(fallback) ?? 0;
      if (count > 0) {
        legacy.set(fallback, count - 1);
        return false;
      }
    }
    return true;
  }

  return { remember, needsInsert };
}
