import { readInboxRoute } from "../slim-whatsapp-trace.server";
import { describe, expect, it } from "vitest";
import { rememberEvolutionPair, findRecordedEvolutionAlternate, isFirstPersistedInbound, shouldDispatchEvolutionInbound, withEvolutionDispatchStatus } from "../evolution-inbound-lifecycle";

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

describe("recorded Evolution identity pairs", () => {
  const lid = "910000012345@lid";
  const phone = "5521999990123@s.whatsapp.net";
  function db(rows: Array<{workspace_id:string;session_id:string;message_id:string;primary:string;alternate:string}>) {
    return {from() {
      let matches = rows;
      return {
        select() { return this; },
        eq(key:keyof typeof rows[number], value:string) { matches=matches.filter(row=>row[key]===value); return this; },
        maybeSingle() { return {data:matches[0]??null,error:null}; }
      };
    }} as unknown as Parameters<typeof findRecordedEvolutionAlternate>[0];
  }
  it("requires the same workspace, session and provider ID for a persisted pair", async () => {
    const table = db([{ workspace_id:"proof",session_id:"s",message_id:"m",primary:phone,alternate:lid }]);
    expect((await findRecordedEvolutionAlternate(table,"proof","s",lid,"other")).alternate).toBeNull();
    expect(await findRecordedEvolutionAlternate(table,"proof","s",lid,"m")).toEqual({alternate:phone,originalStored:true});
    expect((await findRecordedEvolutionAlternate(table,"foreign","s",lid,"m")).alternate).toBeNull();
    expect((await findRecordedEvolutionAlternate(table,"proof","foreign",lid,"m")).alternate).toBeNull();
  });
  it("accepts only an observed, non-conflicting pair in the same session", async () => {
    const table=db([]);
    rememberEvolutionPair("live","s",lid,"1111222333@lid");
    expect((await findRecordedEvolutionAlternate(table,"live","s",lid)).alternate).toBeNull();
    rememberEvolutionPair("live","s",lid,phone);
    expect(await findRecordedEvolutionAlternate(table,"live","s",lid)).toEqual({alternate:phone,originalStored:false});
    rememberEvolutionPair("live","s",lid,"5521988880000@s.whatsapp.net");
    expect((await findRecordedEvolutionAlternate(table,"live","s",lid)).alternate).toBeNull();
  });
});

describe("persisted Inbox routing", () => {
  const rows = {
    lead_activities: [
      {id:"a1",workspace_id:"slim",lead_id:"s-old",type:"message_in",payload:{whatsapp_message_id:"same",whatsapp_session_id:"s1"}},
      {id:"a2",workspace_id:"lobo",lead_id:"l-live",type:"message_in",payload:{whatsapp_message_id:"same",whatsapp_session_id:"l1"}},
    ],
    leads: [
      {id:"s-old",workspace_id:"slim",merged_into_id:"s-live"},
      {id:"s-live",workspace_id:"slim",status:"active"},
      {id:"l-live",workspace_id:"lobo",status:"active"},
    ],
  };
  function database(tables: Record<string, any[]>) {
    return { from(table: string) {
      let values = tables[table];
      const query = {
        select: () => query,
        eq: (key:string, value:string) => { values=values.filter(row=>row[key]===value); return query; },
        contains: (key:string, value:Record<string,string>) => {
          values=values.filter(row=>Object.entries(value).every(([k,v])=>row[key]?.[k]===v)); return query;
        },
        maybeSingle: async () => ({data: values.length===1 ? values[0] : null}),
      };
      return query;
    }};
  }
  it("routes the same provider ID in two workspaces to their own Inbox contacts", async () => {
    const db=database(rows);
    expect((await readInboxRoute(db,"slim","s1","same","a1")).leadId).toBe("s-live");
    expect((await readInboxRoute(db,"lobo","l1","same","a2")).leadId).toBe("l-live");
    await expect(readInboxRoute(db,"slim","l1","same","a2")).rejects.toThrow("scope_mismatch");
    await expect(readInboxRoute(db,"slim","l1","same","a1")).rejects.toThrow("scope_mismatch");
  });
  it("never follows a merge across workspaces or starts a bot without an activity", async () => {
    const db=database({...rows,leads:rows.leads.map(row=>row.id==="s-old"?{...row,merged_into_id:"l-live"}:row)});
    await expect(readInboxRoute(db,"slim","s1","same","a1")).rejects.toThrow("contact_unavailable");
    await expect(readInboxRoute(db,"slim","s1","same",null)).rejects.toThrow("activity_missing");
  });
});
