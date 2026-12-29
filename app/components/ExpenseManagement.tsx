"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  claimAmount,
  claimBucket,
  claimChanges,
  claimEventName,
  claimRef,
  claimStatusLabel,
  claimText,
  claimsTotal,
  countedClaims,
  decisionOf,
  hasWords,
  rupees,
  stampTime,
  wasEdited,
  type ChangeKind,
  type ClaimChange,
  type ClaimRecord
} from "../../lib/claims";
import { downloadCsv } from "../../lib/csv";
import { dayInIndia } from "../../lib/tasks";
import BillPreview from "./BillPreview";
import ClaimChanges, { CHANGE_LABELS } from "./ClaimChanges";
import ClaimsTable from "./ClaimsTable";
import SearchSelect from "./SearchSelect";
import { ApprovalCell, ClaimStats, ClaimsLine, ClaimsNotReady, RefreshLine, summaryOf, useManagedClaims } from "./ManagedClaims";
import "./claims.css";

export type View = "claims" | "people" | "changes";
export type Show = "all" | "pending" | "edited" | "approved" | "rejected" | "deleted";

const VIEWS: { key: View; label: string }[] = [
  { key: "claims", label: "All expenses" },
  { key: "people", label: "By person" },
  { key: "changes", label: "All changes" }
];

const SHOWS: { key: Show; label: string }[] = [
  { key: "all", label: "All" },
  { key: "pending", label: "To approve" },
  { key: "edited", label: "Edited" },
  { key: "approved", label: "Approved" },
  { key: "rejected", label: "Rejected" },
  { key: "deleted", label: "Deleted" }
];

const KINDS = ["filed", "edited", "approved", "back", "rejected", "deleted", "event"] as ChangeKind[];

const isShown = (claim: ClaimRecord, show: Show) =>
  show === "all" || (show === "edited" ? wasEdited(claim.history) : claimBucket(claim) === show);

const NO_FILTERS = { query: "", person: "", event: "", from: "", to: "" };
type Filters = typeof NO_FILTERS;

/* Rows drawn before "Show more", so a year of claims does not make the page heavy. */
const PAGE = 100;

type Member = { id: string; name: string; email: string };

const claimRows = (claims: ClaimRecord[]) => [
  ["Claim", "Filed on", "Filed by", "Event", "Expense date", "Type", "Location", "Amount", "Deleted amount", "Rejected amount", "Status", "Approved by", "Approved on", "Rejected by", "Rejected on", "Deleted by", "Deleted on", "Bills", "Times edited"],
  ...claims.flatMap((claim) => {
    const decided = decisionOf(claim);
    const bucket = claimBucket(claim);
    const who = decided ? decided.by ?? "Someone" : "";
    const when = decided ? dayInIndia(new Date(decided.at)) : "";
    const edits = claimChanges([claim]).filter((change) => change.kind === "edited").length;
    return claim.items.map((item) => [
      claimRef(claim),
      dayInIndia(new Date(claim.submittedAt)),
      claim.user.name,
      claimEventName(claim),
      item.date.slice(0, 10),
      item.type,
      item.location,
      /* Deleted and rejected money each get a column of their own, so that adding up Amount
         gives what is really owed. */
      bucket === "deleted" || bucket === "rejected" ? "" : item.amount,
      bucket === "deleted" ? item.amount : "",
      bucket === "rejected" ? item.amount : "",
      claimStatusLabel(claim),
      bucket === "approved" ? who : "",
      bucket === "approved" ? when : "",
      bucket === "rejected" ? who : "",
      bucket === "rejected" ? when : "",
      claim.deletedAt ? claim.deletedBy?.name.trim() || "Someone" : "",
      claim.deletedAt ? dayInIndia(new Date(claim.deletedAt)) : "",
      claim.attachments.length,
      edits
    ]);
  })
];

const changeRows = (changes: ClaimChange[]) => [
  ["When", "What happened", "Details", "Done by", "Whose expense", "Event", "Amount now", "Status now", "Claim"],
  ...changes.map(({ at, kind, change, by, claim }) => [
    stampTime(at),
    CHANGE_LABELS[kind],
    change,
    by,
    claim.user.name,
    claimEventName(claim),
    claimAmount(claim),
    claimStatusLabel(claim),
    claimRef(claim)
  ])
];

export default function ExpenseManagement({ start }: { start: { view: View; show: Show } }) {
  const managed = useManagedClaims();
  const { claims } = managed;
  const [members, setMembers] = useState<Member[]>([]);
  const [view, setView] = useState<View>(start.view);
  const [show, setShow] = useState<Show>(start.show);
  const [kind, setKind] = useState<ChangeKind | "all">("all");
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [limit, setLimit] = useState(PAGE);
  const [openPerson, setOpenPerson] = useState<string | null>(null);
  const [opened, setOpened] = useState(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const closePreview = useCallback(() => setPreviewUrl(null), []);

  /* Only to list, under "By person", those who have filed nothing. Without it the page
     still shows every claim, so a failure here is not worth a message. */
  useEffect(() => {
    fetch("/api/team")
      .then((response) => (response.ok ? response.json() : []))
      .then((team: (Member & { role: string })[]) => setMembers(team.filter((member) => member.role !== "ACCOUNTANT")))
      .catch(() => {});
  }, []);

  const set = (change: Partial<Filters>) => {
    setFilters((prev) => ({ ...prev, ...change }));
    setLimit(PAGE);
  };
  const filtered = Object.values(filters).some((value) => value.trim());

  const people = useMemo(() => {
    const names = new Map((claims ?? []).map((claim) => [claim.userId, claim.user.name]));
    return [...names].sort((a, b) => a[1].localeCompare(b[1]));
  }, [claims]);
  const events = useMemo(
    () => [...new Set((claims ?? []).map(claimEventName))].sort((a, b) => a.localeCompare(b)),
    [claims]
  );

  const inPeriod = useCallback(
    (at: string) => {
      const day = dayInIndia(new Date(at));
      return (!filters.from || day >= filters.from) && (!filters.to || day <= filters.to);
    },
    [filters.from, filters.to]
  );

  /* Person and event narrow every view. The search and the dates are read against the
     claim in the first two, and against the change itself in "All changes". */
  const inScope = useMemo(
    () =>
      (claims ?? []).filter(
        (claim) =>
          (!filters.person || claim.userId === filters.person) && (!filters.event || claimEventName(claim) === filters.event)
      ),
    [claims, filters.person, filters.event]
  );
  const matching = useMemo(
    () => inScope.filter((claim) => inPeriod(claim.submittedAt) && hasWords(claimText(claim), filters.query)),
    [inScope, inPeriod, filters.query]
  );
  const shown = useMemo(() => matching.filter((claim) => isShown(claim, show)), [matching, show]);

  const changesMatching = useMemo(
    () =>
      claimChanges(inScope).filter(
        (change) =>
          inPeriod(change.at) &&
          hasWords(`${claimText(change.claim)} ${change.change} ${CHANGE_LABELS[change.kind]} ${change.by}`, filters.query)
      ),
    [inScope, inPeriod, filters.query]
  );
  const changes = useMemo(
    () => (kind === "all" ? changesMatching : changesMatching.filter((change) => change.kind === kind)),
    [changesMatching, kind]
  );

  /* Built from the claims as well as the team list. /api/team is active staff only, and money
     owed to somebody who has left still has to be found and approved. */
  const groups = useMemo(() => {
    const byPerson = new Map<string, ClaimRecord[]>();
    shown.forEach((claim) => byPerson.set(claim.userId, [...(byPerson.get(claim.userId) ?? []), claim]));
    const everyone = new Map<string, Member & { departed: boolean }>();
    if (!filtered && show === "all") members.forEach((member) => everyone.set(member.id, { ...member, departed: false }));
    shown.forEach(({ user }) => everyone.set(user.id, { ...user, departed: user.status === "INACTIVE" }));
    return [...everyone.values()]
      .map((person) => ({ person, list: byPerson.get(person.id) ?? [] }))
      .sort((a, b) => Number(!a.list.length) - Number(!b.list.length) || a.person.name.localeCompare(b.person.name));
  }, [shown, members, filtered, show]);

  const unrecorded = useMemo(
    () => inScope.filter((claim) => claimBucket(claim) === "approved" && !decisionOf(claim)).length,
    [inScope]
  );

  const openClaim = (claim: ClaimRecord) => {
    setView("claims");
    setShow("all");
    setFilters({ ...NO_FILTERS, query: claimRef(claim) });
    setLimit(PAGE);
    setOpened((count) => count + 1);
  };

  /* The Open button goes away with the list it was in, so the heading above the expense
     takes the focus, and is brought into view. */
  useEffect(() => {
    if (!opened) return;
    heading.current?.focus({ preventScroll: true });
    heading.current?.scrollIntoView({ block: "start" });
  }, [opened]);

  const isLog = view === "changes";
  const rowCount = isLog ? changes.length : shown.length;
  const table = (list: ClaimRecord[], hidePerson = false) => (
    <ClaimsTable
      claims={list}
      onPreview={setPreviewUrl}
      approver
      hidePerson={hidePerson}
      status={(claim) => <ApprovalCell claim={claim} managed={managed} />}
    />
  );

  return (
    <>
      <section className="page-header">
        <div>
          <h1>Expense Management</h1>
          <p>Approve expenses, and see every change anyone has made to them.</p>
        </div>
      </section>

      <ClaimStats claims={claims} failed={Boolean(managed.problem)} />

      <div className="claim-bar">
        <div className="claim-views" role="group" aria-label="What to show">
          {VIEWS.map((entry) => (
            <button
              key={entry.key}
              type="button"
              className="claim-view"
              aria-pressed={view === entry.key}
              onClick={() => {
                setView(entry.key);
                setLimit(PAGE);
              }}
            >
              {entry.label}
            </button>
          ))}
        </div>
        <RefreshLine managed={managed} />
      </div>

      <section className="panel">
        <div className="panel-header claims-header">
          <div>
            <h2 ref={heading} className="claim-heading" tabIndex={-1}>
              {VIEWS.find((entry) => entry.key === view)!.label}
            </h2>
            <ClaimsLine managed={managed}>
              {isLog ? `${changes.length} change${changes.length === 1 ? "" : "s"}, newest first` : summaryOf(shown)}
            </ClaimsLine>
          </div>
          {rowCount > 0 ? (
            <button
              className="btn-outline hover-text"
              type="button"
              onClick={() =>
                downloadCsv(
                  `${isLog ? "expense-changes" : "expenses"}-${dayInIndia()}`,
                  isLog ? changeRows(changes) : claimRows(shown)
                )
              }
            >
              Download for Excel
            </button>
          ) : null}
        </div>

        {claims && claims.length > 0 ? (
          <>
            <div className="claim-picks">
              {isLog
                ? (["all", ...KINDS] as const).map((key) => (
                    <button
                      key={key}
                      type="button"
                      className="claim-pick"
                      aria-pressed={kind === key}
                      onClick={() => {
                        setKind(key);
                        setLimit(PAGE);
                      }}
                    >
                      {key === "all" ? "All" : CHANGE_LABELS[key]}{" "}
                      <span className="claim-pick-count">
                        {key === "all" ? changesMatching.length : changesMatching.filter((change) => change.kind === key).length}
                      </span>
                    </button>
                  ))
                : SHOWS.map(({ key, label }) => (
                    <button
                      key={key}
                      type="button"
                      className="claim-pick"
                      aria-pressed={show === key}
                      onClick={() => {
                        setShow(key);
                        setLimit(PAGE);
                      }}
                    >
                      {label}{" "}
                      <span className="claim-pick-count">{matching.filter((claim) => isShown(claim, key)).length}</span>
                    </button>
                  ))}
            </div>
            <div className="claim-tools claim-filters">
              <label className="claim-filter-search">
                <span>Search</span>
                <input
                  className="input"
                  type="search"
                  value={filters.query}
                  onChange={(event) => set({ query: event.target.value })}
                  placeholder={isLog ? "Name, event, amount or what changed" : "Name, event, type, place, amount or claim number"}
                />
              </label>
              <label>
                <span>Whose expense</span>
                <select className="input select" value={filters.person} onChange={(event) => set({ person: event.target.value })}>
                  <option value="">Everyone</option>
                  {people.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>Event</span>
                <SearchSelect
                  value={filters.event}
                  onChange={(value) => set({ event: value })}
                  options={events.map((name) => ({ value: name, label: name }))}
                  label="Event"
                  placeholder="Any event"
                  clearable
                />
              </label>
              <label>
                <span>{isLog ? "Changed from" : "Filed from"}</span>
                <input
                  className="input"
                  type="date"
                  value={filters.from}
                  max={filters.to || undefined}
                  onChange={(event) => set({ from: event.target.value })}
                />
              </label>
              <label>
                <span>{isLog ? "Changed until" : "Filed until"}</span>
                <input
                  className="input"
                  type="date"
                  value={filters.to}
                  min={filters.from || undefined}
                  onChange={(event) => set({ to: event.target.value })}
                />
              </label>
              {filtered ? (
                <button className="link-button hover-text" type="button" onClick={() => set(NO_FILTERS)}>
                  Clear all
                </button>
              ) : null}
            </div>
          </>
        ) : null}

        <div className="panel-body">
          {!claims ? (
            <ClaimsNotReady managed={managed} />
          ) : claims.length === 0 ? (
            <div className="empty-state">Nobody has filed an expense yet.</div>
          ) : rowCount === 0 ? (
            <div className="empty-state">{isLog ? "No change matches that." : "No expense matches that."}</div>
          ) : isLog ? (
            <ClaimChanges changes={changes.slice(0, limit)} onOpen={openClaim} />
          ) : view === "claims" ? (
            table(shown.slice(0, limit))
          ) : (
            <div className="claims-list">
              {groups.map(({ person, list }) => {
                const isOpen = openPerson === person.id;
                const pending = countedClaims(list).filter((claim) => claim.status === "INACTIVE");
                return (
                  <div key={person.id} className="claims-group">
                    <button
                      className="claims-toggle"
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => setOpenPerson(isOpen ? null : person.id)}
                    >
                      <div>
                        <strong>{person.name}</strong>
                        {person.departed ? <span className="muted"> (no longer with the company)</span> : null}
                        <div className="muted">{person.email}</div>
                      </div>
                      <span className="muted claim-group-sum">
                        {list.length ? summaryOf(list) : "Nothing filed"}
                        {pending.length ? <strong>{rupees(claimsTotal(pending))} to approve</strong> : null}
                      </span>
                    </button>
                    {isOpen && list.length ? <div className="claims-table-wrap">{table(list, true)}</div> : null}
                  </div>
                );
              })}
            </div>
          )}
          {view !== "people" && rowCount > limit ? (
            <div className="claim-more">
              <button className="btn-outline hover-text" type="button" onClick={() => setLimit((prev) => prev + PAGE)}>
                Show {Math.min(PAGE, rowCount - limit)} more of {rowCount - limit}
              </button>
            </div>
          ) : null}
        </div>

        {isLog && claims && unrecorded > 0 ? (
          <p className="claim-note muted">
            Changes have been recorded since 24 December 2026. {unrecorded === 1 ? "One expense was" : `${unrecorded} expenses were`}{" "}
            approved before that, so this list cannot say who approved {unrecorded === 1 ? "it" : "them"} or when.
          </p>
        ) : null}
      </section>

      {previewUrl ? <BillPreview url={previewUrl} onClose={closePreview} /> : null}
    </>
  );
}
