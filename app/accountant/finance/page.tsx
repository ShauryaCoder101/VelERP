"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { claimDay, claimProblem, hasWords, rupees } from "../../../lib/claims";
import { downloadCsv } from "../../../lib/csv";
import { hasMoney, leftToPay, type EventMoney } from "../../../lib/event-money";
import { dayInIndia } from "../../../lib/tasks";
import "../../components/claims.css";

type Pick = "all" | "running" | "finished";

const PICKS: { key: Pick; label: string }[] = [
  { key: "all", label: "All" },
  { key: "running", label: "Not finished" },
  { key: "finished", label: "Finished" }
];

const PHASES: Record<string, string> = {
  IDEATION: "Ideation",
  PITCHING: "Pitching",
  BIDDING: "Bidding",
  PREPARATION: "Preparation",
  ONGOING: "Ongoing",
  FINISHED: "Finished"
};

const COLUMNS: { label: string; of: (event: EventMoney) => number }[] = [
  { label: "Expenses to approve", of: (event) => event.toApprove },
  { label: "Expenses approved", of: (event) => event.approved },
  { label: "Agreed with vendors", of: (event) => event.agreed },
  { label: "Advance paid to vendors", of: (event) => event.advance },
  { label: "Total paid to vendors", of: (event) => event.paid },
  { label: "Left to pay vendors", of: leftToPay },
  { label: "Sanctioned to team", of: (event) => event.sanctioned }
];

const NOT_LOADED = "The figures could not be loaded.";

const isPicked = (event: EventMoney, pick: Pick) =>
  pick === "all" || (event.id !== null && (pick === "finished") === (event.phase === "FINISHED"));

export default function FinancePage() {
  const [events, setEvents] = useState<EventMoney[] | null>(null);
  const [problem, setProblem] = useState("");
  const [pick, setPick] = useState<Pick>("all");
  const [query, setQuery] = useState("");

  const load = useCallback(async () => {
    setProblem("");
    try {
      const response = await fetch("/api/finance/events");
      if (!response.ok) {
        setProblem(await claimProblem(response, NOT_LOADED));
        return;
      }
      setEvents(await response.json());
    } catch {
      setProblem(NOT_LOADED);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const withMoney = useMemo(() => (events ?? []).filter(hasMoney), [events]);
  const matching = useMemo(
    () => withMoney.filter((event) => hasWords(`${event.eventName} ${event.companyName}`, query)),
    [withMoney, query]
  );
  const shown = matching.filter((event) => isPicked(event, pick));
  /* Neither finished nor running, so choosing one of those takes it out of the total. */
  const leftOut = pick === "all" ? undefined : matching.find((event) => !event.id);
  const eventCount = shown.filter((event) => event.id).length;
  const empty = (events ?? []).filter((event) => event.id && !hasMoney(event)).length;

  const download = () =>
    downloadCsv(`event-costs-${dayInIndia()}`, [
      ["Event", "Client", "Stage", "Ends on", ...COLUMNS.map((column) => column.label)],
      ...shown.map((event) => [
        event.eventName,
        event.companyName,
        PHASES[event.phase] ?? event.phase,
        event.toDate?.slice(0, 10) ?? "",
        ...COLUMNS.map((column) => column.of(event))
      ])
    ]);

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Finance</h1>
          <p>What each event has cost so far: expenses, vendors and money sanctioned to the team.</p>
        </div>
      </section>

      <section className="panel">
        <div className="panel-header claims-header">
          <div>
            <h2>Cost by event</h2>
            <p className="muted" role="status">
              {events ? `${eventCount} event${eventCount === 1 ? "" : "s"}, latest first` : problem ? null : "Loading…"}
            </p>
          </div>
          {shown.length > 0 ? (
            <button className="btn-outline hover-text" type="button" onClick={download}>
              Download for Excel
            </button>
          ) : null}
        </div>

        {withMoney.length > 0 ? (
          <>
            <div className="claim-picks">
              {PICKS.map(({ key, label }) => (
                <button key={key} type="button" className="claim-pick" aria-pressed={pick === key} onClick={() => setPick(key)}>
                  {label} <span className="claim-pick-count">{matching.filter((event) => event.id && isPicked(event, key)).length}</span>
                </button>
              ))}
            </div>
            <div className="claim-tools">
              <input
                className="input claim-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search an event or client"
                aria-label="Search events"
              />
            </div>
          </>
        ) : null}

        <div className="panel-body">
          {problem ? (
            <div key="problem" className="empty-state" role="alert">
              <p>{problem}</p>
              <button className="btn-outline hover-text" type="button" onClick={load}>
                Try again
              </button>
            </div>
          ) : !events ? (
            <div key="loading" aria-hidden="true">
              <div className="skeleton skeleton-text long" />
              <div className="skeleton skeleton-text medium" />
              <div className="skeleton skeleton-text short" />
            </div>
          ) : withMoney.length === 0 ? (
            <div className="empty-state">No event has any expense, vendor payment or sanctioned amount yet.</div>
          ) : shown.length === 0 ? (
            <div className="empty-state">No event matches that.</div>
          ) : (
            <div className="table-wrap">
              <table className="claims-table claim-mine-table">
                <thead>
                  <tr>
                    <th>Event</th>
                    {COLUMNS.map((column) => (
                      <th key={column.label} className="claim-money">
                        {column.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((event) => (
                    <tr key={event.id ?? "none"}>
                      <td>
                        {event.id ? (
                          <Link href={`/accountant/events/${event.id}`} className="hover-text">
                            <strong>{event.eventName}</strong>
                          </Link>
                        ) : (
                          <strong>{event.eventName}</strong>
                        )}
                        <span className="cell-meta">
                          {event.id && event.toDate
                            ? `${event.companyName} · ${PHASES[event.phase] ?? event.phase} · ends ${claimDay(event.toDate)}`
                            : "Expenses filed without an event, or whose event was deleted"}
                        </span>
                      </td>
                      {COLUMNS.map((column) => (
                        <td key={column.label} className="claim-money">
                          {column.of(event) > 0 ? rupees(column.of(event)) : "—"}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {shown.length > 1 ? (
                    <tr className="claim-total">
                      <td>Total</td>
                      {COLUMNS.map((column) => (
                        <td key={column.label} className="claim-money">
                          {rupees(shown.reduce((sum, event) => sum + column.of(event), 0))}
                        </td>
                      ))}
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {!problem && leftOut ? (
          <p className="claim-note muted">
            {rupees(leftOut.toApprove + leftOut.approved)} of expenses with no event is counted only under All.
          </p>
        ) : null}
        {!problem && withMoney.length > 0 && empty > 0 ? (
          <p className="claim-note muted">
            {empty} more event{empty === 1 ? " has" : "s have"} no money recorded yet, so {empty === 1 ? "it is" : "they are"} not listed.
          </p>
        ) : null}
      </section>
    </>
  );
}
