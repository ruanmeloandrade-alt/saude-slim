import { describe, expect, it } from "vitest";
import { findRecordedEvolutionAlternate, isFirstPersistedInbound, shouldDispatchEvolutionInbound, withEvolutionDispatchStatus } from "../evolution-inbound-lifecycle";

describe("Evolution inbound lifecycle", () => {
  it("does not start automation on recovered history, including provider replay", () => {
    expect(shouldDispatchEvolutionInbound({ fromMe: false, activityExists: true, dispatchStatus: "suppressed_recovery_review" })).toBe(false);
    expect(shouldDispatchEvolutionInbound({ fromMe: false, activityExists: false, dispatchStatus: null, recoveryReviewHeld: true })).toBe(false);
    expect(shouldDispatchEvolutionInbound({ fromMe: false, activityExists: true, dispatchStatus: "error", recoveryReviewHeld: true })).toBe(false);
  });
  it("dispatches a fresh inbound", () => {
    expect(shouldDispatchEvolutionInbound({ fromMe: false, activityExists: false, dispatchStatus: null })).toBe(true);
  });
  it("retries a persisted inbound whose previous dispatch errored", () => {
    expect(shouldDispatchEvolutionInbound({ fromMe: false, activityExists: true, dispatchStatus: "error" })).toBe(true);
  });
  it("retries legacy persisted inbound without dispatch marker", () => {
    expect(shouldDispatchEvolutionInbound({ fromMe: false, activityExists: true, dispatchStatus: undefined })).toBe(true);
  });
  it("does not dispatch an inbound twice after successful completion", () => {
    expect(shouldDispatchEvolutionInbound({ fromMe: false, activityExists: true, dispatchStatus: "dispatched" })).toBe(false);
  });
  it("never dispatches outbound messages", () => {
    expect(shouldDispatchEvolutionInbound({ fromMe: true, activityExists: false, dispatchStatus: null })).toBe(false);
  });
  it("records and clears dispatch errors across retry lifecycle", () => {
    const failed = withEvolutionDispatchStatus({ text: "oi" }, "error", "boom");
    expect(failed).toMatchObject({ inbound_dispatch_status: "error", inbound_dispatch_error: "boom" });
    const done = withEvolutionDispatchStatus(failed, "dispatched");
    expect(done.inbound_dispatch_status).toBe("dispatched");
    expect(done).not.toHaveProperty("inbound_dispatch_error");
    expect(done).toHaveProperty("inbound_dispatched_at");
  });
});

describe("first persisted inbound", () => {
  it("selects one activity when both messages already exist and timestamps tie", async () => {
    const rows = [
      { workspace_id: "other", lead_id: "lead", type: "message_in", occurred_at: 0, id: "foreign" },
      { workspace_id: "ws", lead_id: "other", type: "message_in", occurred_at: 0, id: "unrelated" },
      { workspace_id: "ws", lead_id: "lead", type: "message_out", occurred_at: 0, id: "sent" },
      { workspace_id: "ws", lead_id: "lead", type: "message_in", occurred_at: 1, id: "b" },
      { workspace_id: "ws", lead_id: "lead", type: "message_in", occurred_at: 1, id: "a" },
    ];
    type Row = typeof rows[number];
    const db = { from() {
      let matches = [...rows];
      const orders: (keyof Row)[] = [];
      return {
        select() { return this; },
        eq(k: keyof Row, v: string) { matches = matches.filter(row => row[k] === v); return this; },
        order(k: keyof Row) { orders.push(k); return this; },
        limit() { return this; },
        maybeSingle() {
          matches.sort((a, b) => {
            for (const k of orders) {
              if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
            }
            return 0;
          });
          return { data: matches[0] ?? null, error: null };
        },
      };
    } } as unknown as Parameters<typeof isFirstPersistedInbound>[0];
    const first = (id: string | null) => isFirstPersistedInbound(db, "ws", "lead", id);
    expect(await Promise.all([first("a"), first("b")])).toEqual([true, false]);
    expect(await first(null)).toBe(false);
    await expect(isFirstPersistedInbound(db, "missing", "lead", "a")).rejects.toThrow();
  });
});

describe("recorded Evolution identity pair", () => {
  const lid = "910000012345@lid";
  const number = "5521999990123@s.whatsapp.net";
  const base = { workspace_id: "w", session_id: "s", remote_jid: lid, to_jid: number, alternate: number };
  function lookup(rows: (typeof base)[]) {
    const db = { from() {
      let matched = [...rows];
      return {
        select() { return this; },
        eq(key: string, value: string) {
          const field = key === "raw->data->key->>remoteJid" ? "remote_jid" : key as keyof typeof base;
          matched = matched.filter(row => row[field] === value);
          return this;
        },
        like() { matched = matched.filter(row => row.alternate.endsWith("@s.whatsapp.net")); return this; },
        not() { return this; },
        order(_key: string, options: {ascending: boolean}) {
          matched.sort((a,b) => a.to_jid.localeCompare(b.to_jid) * (options.ascending ? 1 : -1));
          return this;
        },
        limit() { return this; },
        maybeSingle() { return { data: matched[0] ?? null, error: null }; },
      };
    }} as unknown as Parameters<typeof findRecordedEvolutionAlternate>[0];
    return findRecordedEvolutionAlternate(db, "w", "s", lid);
  }
  it("accepts a consistent exact pair inside the same workspace and session", async () => {
    expect(await lookup([base, base])).toBe(number);
    expect(await lookup([{ ...base, workspace_id: "other" }, { ...base, session_id: "other" }])).toBeNull();
  });
  it("leaves unknown, unverified and conflicting pairs unresolved", async () => {
    expect(await lookup([])).toBeNull();
    expect(await lookup([{ ...base, alternate: "111111111@lid" }])).toBeNull();
    const other = "5521988880123@s.whatsapp.net";
    expect(await lookup([base, { ...base, to_jid: other, alternate: other }])).toBeNull();
  });
});
