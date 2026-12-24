/**
 * Which departments are on duty.
 *
 * The schedules live in QStash and fire regardless of what the code thinks, so
 * this is the in-repo answer to "what is the company currently doing" -- a
 * question that previously could only be answered by opening the Upstash
 * console. A department that is off duty still gets woken by its schedule; its
 * job endpoint simply declines the work and returns, claiming no run and
 * spending nothing.
 *
 * Standing a department down here is deliberately not the same as deleting its
 * schedule. The schedule is the arrangement; this is the assignment. Pausing
 * the schedule as well only saves the wasted delivery.
 *
 * Only the endpoints that *begin* a day's work consult this: market-close,
 * trading and the two strategy jobs. `trading-tick` and `trading-close` do not,
 * on purpose -- they service a session that is already open, and gating them
 * would mean a desk stood down at 09:30 stops running its stop-losses and never
 * flattens what it is holding. A session that was never opened is already a
 * no-op there, because `findTodayRun` finds nothing.
 */

export type Department = "market-report" | "trading" | "strategy";

export type Duty = {
  onDuty: boolean;
  /** KST date the current assignment took effect. */
  since: string;
  /** Why it is in this state. Shown in the job response, so keep it one line. */
  note: string;
};

export const ROSTER: Record<Department, Duty> = {
  /**
   * Stood down 2026-12-24, together with the trading desk.
   *
   * Nothing is wrong with it -- it ran every session from 08-30 to 12-23 and
   * cost about $0.11 a day. It is stood down because its only consumer is the
   * trading desk: the sector outlook exists to tell `agent-v1` apart from the
   * rule-based desk beside it, and with the desk stood down the report is
   * written for nobody.
   *
   * It goes back on duty with the desk, and deliberately one session earlier
   * -- `openSession` records the age of the outlook it trades on, and a desk
   * that opens before the first report has run is a morning traded blind.
   */
  "market-report": {
    onDuty: false,
    since: "2026-12-24",
    note: "Stood down with the trading desk; its only reader is off duty.",
  },

  /**
   * Stood down 2026-12-24. The paper account's 모의투자 registration lapsed:
   * Korea Investment answers `inquire-balance` with rt_cd=1 "모의투자
   * 신청내역을 확인하세요", which is a refusal after a successful
   * authentication -- the app key still works, the account is simply no
   * longer enrolled.
   *
   * Every morning since has opened a run, failed every tick in silence, and
   * announced itself once at the 15:15 close. Standing the desk down stops
   * all of it: no run is claimed, so `findTodayRun` finds nothing and the
   * ticks, the close and the watcher chain are all no-ops.
   *
   * The order of repair is deliberate. The strategy is being reworked first,
   * and only then are paper credentials re-issued -- re-enrolling now would
   * buy a fresh account for a desk that is about to be rewritten, and the
   * registration would likely lapse again before it traded.
   *
   * Note for whoever brings it back: if the re-issue produces a new app key,
   * clear the cached token as well (`delete from kis_tokens where
   * environment = 'demo'`). `accessToken` keys its cache by environment
   * alone, so a token minted with the retired key is served until it expires.
   */
  trading: {
    onDuty: false,
    since: "2026-12-24",
    note: "Stood down; paper registration lapsed and the strategy is being reworked.",
  },

  /**
   * Stood down 2026-08-29, awaiting reassignment.
   *
   * Not a fault -- the department worked, filing an idea a day from 07-27 to
   * 08-05. It is stood down because of what it cost: `strategy/search` was
   * $17.85 of the company's $21.35 total, 84% of all model spend, at $0.85 a
   * call. The web search results come back into context at roughly 127k input
   * tokens per call, which is where the money goes -- the per-search fee is
   * minor next to that.
   *
   * Before it goes back on duty, that call is the thing to change: summarise
   * or truncate the search results before they are fed back, or move the
   * search itself to the cheap model.
   */
  strategy: {
    onDuty: false,
    since: "2026-08-29",
    note: "Stood down pending reassignment; the search step needs to get cheaper first.",
  },
};

export function onDuty(department: Department): boolean {
  return ROSTER[department].onDuty;
}

/** The body a job endpoint returns when its department is off duty. */
export function standbyResponse(department: Department): Response {
  const duty = ROSTER[department];
  return Response.json(
    {
      department,
      status: "standby",
      since: duty.since,
      note: duty.note,
      enqueued: false,
    },
    { status: 200 },
  );
}
