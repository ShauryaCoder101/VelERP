/* Turning a block of spreadsheet cells into task drafts.

   The team's old sheet has four loose columns — what is to be done, who is on it,
   where it stands, and dates as text — and the columns are not always in that
   order. Nothing here touches the DOM: the dialog reads the clipboard and hands
   this the cells, so the rules can be tested on their own. */

import { newClientId } from "./client-id";
import { BATCH_MAX, LABEL_MAX, statusLabel, TASK_STATUSES, TITLE_MAX, type TaskOptions } from "./tasks";

export type PastedCell = { text: string; done?: boolean };

export type TaskDraft = {
  key: string;
  include: boolean;
  event: { eventId: string | null; eventLabel: string | null };
  title: string;
  assigneeIds: string[];
  /** Names the sheet gave that no ERP account matches. */
  unknownPeople: string[];
  /** Names that were spelled differently in the sheet, so the reader can check them. */
  guessedPeople: string[];
  due: string | null;
  status: "TBD" | "WAITING_CLIENT";
  note: string;
};

/** The drafts, plus how many rows the BATCH_MAX cap left out. */
export type TaskDrafts = TaskDraft[] & { dropped: number };

/* ── Clipboard text ───────────────────────────────────────── */

/** Excel and Sheets write tab-separated rows, quoting any cell that holds a tab,
    a line break or a quote, with inner quotes doubled. */
export function cellsFromText(tsv: string): PastedCell[][] {
  const rows: PastedCell[][] = [];
  let row: PastedCell[] = [];
  let cell = "";
  let quoted = false;
  let i = 0;

  const endCell = () => {
    row.push({ text: cell });
    cell = "";
  };
  const endRow = () => {
    endCell();
    rows.push(row);
    row = [];
  };

  while (i < tsv.length) {
    const ch = tsv[i];
    if (quoted) {
      if (ch === '"') {
        if (tsv[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell === "") {
      quoted = true;
      i += 1;
      continue;
    }
    if (ch === "\t") {
      endCell();
      i += 1;
      continue;
    }
    if (ch === "\r" || ch === "\n") {
      endRow();
      if (ch === "\r" && tsv[i + 1] === "\n") i += 1;
      i += 1;
      continue;
    }
    cell += ch;
    i += 1;
  }
  if (cell !== "" || row.length > 0) endRow();

  /* A trailing newline is not an empty row. */
  while (rows.length > 0 && rows[rows.length - 1].every((c) => c.text.trim() === "")) rows.pop();
  return rows;
}

/* ── Small helpers ────────────────────────────────────────── */

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

const lower = (text: string) => clean(text).toLowerCase();

/** For comparing names: no case, no dots, no brackets, no honorifics. */
const nameKey = (raw: string) =>
  raw
    .toLowerCase()
    .replace(/[().,"'’]/g, " ")
    .replace(/\b(sir|mam|ma'am|maam)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const editDistanceAtMostOne = (a: string, b: string) => {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let slips = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    slips += 1;
    if (slips > 1) return false;
    if (a.length === b.length) {
      i += 1;
      j += 1;
    } else if (a.length > b.length) i += 1;
    else j += 1;
  }
  return slips + (a.length - i) + (b.length - j) <= 1;
};

/* ── Dates ────────────────────────────────────────────────── */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

const pad = (n: number) => String(n).padStart(2, "0");

const makeDay = (year: number, month: number, day: number): string | null => {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const made = new Date(Date.UTC(year, month - 1, day));
  if (made.getUTCMonth() !== month - 1 || made.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
};

/** With no year written, the year that puts the date nearest to today. */
const nearestYear = (month: number, day: number, today: string): string | null => {
  const here = Date.parse(`${today}T00:00:00Z`);
  const base = Number(today.slice(0, 4));
  let best: string | null = null;
  let bestGap = Infinity;
  for (const year of [base - 1, base, base + 1]) {
    const made = makeDay(year, month, day);
    if (!made) continue;
    const gap = Math.abs(Date.parse(`${made}T00:00:00Z`) - here);
    if (gap < bestGap) {
      bestGap = gap;
      best = made;
    }
  }
  return best;
};

const fullYear = (raw: string) => {
  const n = Number(raw);
  if (raw.length >= 3) return n;
  return n < 70 ? 2000 + n : 1900 + n;
};

type Found = { day: string; start: number; end: number };

/* Day always comes first. A bare "8-11" is a range, not a date, so the dashed
   form is only read as a date when it carries a year. */
const PATTERNS: { re: RegExp; read: (m: RegExpExecArray, today: string) => string | null }[] = [
  {
    re: /\b(\d{4})-(\d{2})-(\d{2})(?:[ T]\d{2}:\d{2}(?::\d{2})?)?\b/g,
    read: (m) => makeDay(Number(m[1]), Number(m[2]), Number(m[3]))
  },
  {
    re: /\b(\d{1,2})\s*[./]\s*(\d{1,2})(?:\s*[./]\s*(\d{2,4}))?\b/g,
    read: (m, today) => (m[3] ? makeDay(fullYear(m[3]), Number(m[2]), Number(m[1])) : nearestYear(Number(m[2]), Number(m[1]), today))
  },
  {
    re: /\b(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{2,4})\b/g,
    read: (m) => makeDay(fullYear(m[3]), Number(m[2]), Number(m[1]))
  },
  {
    /* "24 Dec", "24th of December, 2026" and Excel's own "24-Dec-26". A two-figure year has
       to be joined on, or the end of "24 Dec-26 Dec" would be read as one. */
    re: /\b(\d{1,2})\s*(?:st|nd|rd|th)?\s*(?:of\s+|[-/]\s*)?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:(?:,?\s*|[-/])(\d{4})|[-/'](\d{2})(?!\s*(?:st|nd|rd|th)?\s*[-/]?\s*(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)))?\b/gi,
    read: (m, today) => {
      const month = MONTHS.indexOf(m[2].toLowerCase().slice(0, 3)) + 1;
      const year = m[3] ?? m[4];
      return year ? makeDay(fullYear(year), month, Number(m[1])) : nearestYear(month, Number(m[1]), today);
    }
  },
  {
    re: /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+|-)(\d{1,2})(?:st|nd|rd|th)?(?:(?:,?\s*|-)(\d{4}))?\b/gi,
    read: (m, today) => {
      const month = MONTHS.indexOf(m[1].toLowerCase().slice(0, 3)) + 1;
      return m[3] ? makeDay(Number(m[3]), month, Number(m[2])) : nearestYear(month, Number(m[2]), today);
    }
  }
];

/** Every date in the text, in the order they are written, without overlaps. */
const findDates = (text: string, today: string): Found[] => {
  const found: Found[] = [];
  for (const { re, read } of PATTERNS) {
    re.lastIndex = 0;
    let m = re.exec(text);
    while (m) {
      const day = read(m, today);
      if (day && !found.some((f) => m!.index < f.end && f.start < m!.index + m![0].length)) {
        found.push({ day, start: m.index, end: m.index + m[0].length });
      }
      m = re.exec(text);
    }
  }
  return found.sort((a, b) => a.start - b.start);
};

/** Several dates in one cell means the last one; "this week" means none. */
export const dueFromText = (text: string, today: string): string | null => {
  const found = findDates(text, today);
  return found.length > 0 ? found[found.length - 1].day : null;
};

/** How much of the cell is nothing but a date, for finding the date column. */
const dateScore = (text: string, today: string): number => {
  const found = findDates(text, today);
  if (found.length === 0) return 0;
  let rest = text;
  for (const f of [...found].reverse()) rest = rest.slice(0, f.start) + rest.slice(f.end);
  const left = rest.replace(/[\s,&/.\-–—()]+/g, "").length;
  if (left === 0) return 1;
  if (left <= 12) return 0.7;
  return 0.2;
};

/* ── People ───────────────────────────────────────────────── */

const EVERYONE = new Set(["all", "all team", "everyone", "team", "all teams", "whole team"]);

const splitPeople = (text: string) =>
  text
    .split(/\s+and\s+|[,&/+]|\s-\s/gi)
    .map((part) => clean(part))
    .filter(Boolean);

type Person = { id: string; name: string };

/** The one person this name can mean, or null when it fits none or several. `guessed` is
    set when the sheet spells it differently, so whoever pastes can see it was a guess. */
const matchPerson = (raw: string, people: Person[]): { person: Person; guessed: boolean } | null => {
  const want = nameKey(raw);
  if (!want) return null;
  const hits = (test: (key: string, first: string) => boolean) => {
    const out = people.filter((p) => {
      const key = nameKey(p.name);
      return test(key, key.split(" ")[0]);
    });
    return out.length === 1 ? out[0] : null;
  };
  /* A whole sentence is not somebody's name, however it starts, so the loose
     rules below are offered nothing longer than a name. */
  const name = want.split(" ").length <= 2 && want.length <= 20;
  const exact = hits((key) => key === want) || hits((_key, first) => first === want);
  if (exact) return { person: exact, guessed: false };
  if (!name) return null;
  /* A longer first name is somebody else's, so "want" may only add a word of its own, and
     a one-letter slip may not be a letter on the end. */
  const near =
    hits((_key, first) => (want.length >= 4 && first.startsWith(want)) || (first.length >= 4 && want.startsWith(`${first} `))) ||
    hits((_key, first) => first.length >= 5 && want.length >= 5 && !want.startsWith(first) && editDistanceAtMostOne(first, want));
  return near ? { person: near, guessed: true } : null;
};

type ReadPeople = { ids: string[]; unknown: string[]; guessed: string[]; everyone: boolean };

const readPeople = (text: string, people: Person[]): ReadPeople => {
  const ids: string[] = [];
  const unknown: string[] = [];
  const guessed: string[] = [];
  let everyone = false;
  for (const part of splitPeople(text)) {
    if (EVERYONE.has(nameKey(part))) {
      everyone = true;
      for (const p of people) if (!ids.includes(p.id)) ids.push(p.id);
      continue;
    }
    const found = matchPerson(part, people);
    if (found) {
      if (!ids.includes(found.person.id)) ids.push(found.person.id);
      if (found.guessed) guessed.push(`${part} read as ${found.person.name.trim()}`);
    } else if (!unknown.includes(part)) unknown.push(part);
  }
  return { ids, unknown, guessed, everyone };
};

/** 1 when every name in the cell is somebody, for finding the people column. */
const peopleScore = (text: string, people: Person[]): number => {
  const trimmed = clean(text);
  if (!trimmed || trimmed.length > 70) return 0;
  const parts = splitPeople(trimmed);
  if (parts.length === 0) return 0;
  let hit = 0;
  for (const part of parts) if (EVERYONE.has(nameKey(part)) || matchPerson(part, people)) hit += 1;
  return hit / parts.length;
};

/* ── Events ───────────────────────────────────────────────── */

/* Words that say nothing about which event this is. */
const GENERIC = new Set([
  "event",
  "events",
  "launch",
  "meeting",
  "setup",
  "shoot",
  "activity",
  "activation",
  "brief",
  "product",
  "new",
  "final",
  "the",
  "and",
  "for",
  "with",
  "day",
  "days",
  "pitch",
  "show",
  "stall",
  "booth",
  "project",
  "work",
  "india",
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec"
]);

const wordsOf = (name: string) =>
  lower(name)
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !GENERIC.has(w) && !/^\d+$/.test(w));

type EventIndex = { id: string; name: string; words: string[] }[];

/** Each event's own words: a word two events share names the client, not the event. */
const indexEvents = (events: TaskOptions["events"]): EventIndex => {
  const seen = new Map<string, number>();
  for (const event of events) for (const word of new Set(wordsOf(event.name))) seen.set(word, (seen.get(word) ?? 0) + 1);
  return events.map((event) => ({ id: event.id, name: lower(event.name), words: [...new Set(wordsOf(event.name))].filter((w) => seen.get(w) === 1) }));
};

/* The one event the text is plainly about, or null. Two of the event's own words
   have to appear, so a name the task shares with a sister event is not enough;
   an event with a single word of its own is matched on that word. A tie is no
   match. */
const matchEvent = (text: string, index: EventIndex): string | null => {
  const words = new Set(lower(text).split(/[^a-z0-9]+/));
  let best: string | null = null;
  let bestHits = 0;
  let tied = false;
  for (const event of index) {
    const hits = event.words.filter((w) => words.has(w)).length;
    if (hits < Math.min(2, event.words.length) || hits === 0) continue;
    if (hits > bestHits) {
      bestHits = hits;
      best = event.id;
      tied = false;
    } else if (hits === bestHits) tied = true;
  }
  return tied ? null : best;
};

/* ── Status and closed rows ───────────────────────────────── */

const WAITING = [
  /\bctr\b/i,
  /client\s+to\s+revert/i,
  /\bpo\s+(is\s+)?awaited\b/i,
  /\b(awaiting|pending|awaited)\b[^.;]{0,40}\b(client|approval|po)\b/i,
  /\b(client|approval|po)\b[^.;]{0,40}\b(awaiting|awaited|pending)\b/i
];

const statusFrom = (note: string): "TBD" | "WAITING_CLIENT" =>
  WAITING.some((re) => re.test(note)) ? "WAITING_CLIENT" : "TBD";

const STATUS_WORDS = new Set(["", ...TASK_STATUSES.map((status) => status.label.toLowerCase())]);

const FINISHED_NOTE = /^(closed|done|completed|lost)\.?$/i;

/* ── Columns ──────────────────────────────────────────────── */

const HEADER_WORDS = new Set([
  "event",
  "task",
  "tasks",
  "poc",
  "deadline",
  "status",
  "timelines",
  "timeline",
  "client",
  "project",
  "date",
  "dates",
  "ops",
  "creative",
  "funnel",
  "note",
  "notes",
  "remarks",
  "s.no.",
  "s.no",
  "sr",
  "sr no",
  "#"
]);

type Columns = {
  title: number;
  event: number | null;
  people: number | null;
  due: number | null;
  status: number | null;
  note: number[];
};

/* A heading row names its columns, so nothing has to be guessed: ours, or any sheet
   with a "Task" column beside another heading. */
const headerColumns = (row: PastedCell[]): Columns | null => {
  const cells = row.map((c) => lower(c.text));
  const at = (...names: string[]) => {
    const col = cells.findIndex((cell) => names.includes(cell));
    return col < 0 ? null : col;
  };
  const title = at("task", "tasks");
  if (title === null || cells.filter((cell) => HEADER_WORDS.has(cell)).length < 2) return null;
  const found = {
    title,
    event: at("event", "client", "project"),
    people: at("poc", "ops"),
    due: at("deadline", "timelines", "timeline", "date", "dates"),
    status: at("status")
  };
  const used = new Set([...Object.values(found), at("s.no.", "s.no", "sr", "sr no", "#"), at("added by")]);
  return { ...found, note: cells.map((_c, i) => i).filter((i) => !used.has(i)) };
};

/* Without a header: the people column is the one whose cells are names, the date
   column the one whose cells are dates, the event column the one whose cells are
   nothing but event names, then the first column left is the task. */
const guessColumns = (rows: PastedCell[][], people: Person[], index: EventIndex, today: string): Columns => {
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const scores = (score: (text: string) => number) =>
    Array.from({ length: width }, (_v, col) => {
      const cells = rows.map((row) => row[col]?.text ?? "").filter((text) => clean(text) !== "");
      if (cells.length < Math.max(2, rows.length * 0.3)) return 0;
      return cells.reduce((sum, text) => sum + score(text), 0) / cells.length;
    });

  const peopleScores = scores((text) => peopleScore(text, people));
  const dateScores = scores((text) => dateScore(text, today));

  const pick = (list: number[], floor: number, skip: number | null) => {
    let best: number | null = null;
    list.forEach((value, col) => {
      if (col === skip || value < floor) return;
      if (best === null || value > list[best]) best = col;
    });
    return best;
  };

  const peopleCol = pick(peopleScores, 0.6, null);
  const dueCol = pick(dateScores, 0.45, peopleCol);
  const names = new Set(["internal", ...index.map((event) => event.name)]);
  const eventScores = scores((text) => (names.has(lower(text)) ? 1 : 0)).map((value, col) => (col === peopleCol || col === dueCol ? 0 : value));
  const eventCol = pick(eventScores, 0.6, null);
  const rest = Array.from({ length: width }, (_v, i) => i).filter((i) => i !== peopleCol && i !== dueCol);
  const others = rest.filter((i) => i !== eventCol);
  /* An event column on its own is the task list itself. */
  if (others.length === 0) return { title: rest[0] ?? 0, event: null, people: peopleCol, due: dueCol, status: null, note: [] };
  return { title: others[0], event: eventCol, people: peopleCol, due: dueCol, status: null, note: others.slice(1) };
};

/* ── Rows ─────────────────────────────────────────────────── */

const isHeaderRow = (row: PastedCell[]) => {
  const filled = row.map((c) => lower(c.text)).filter(Boolean);
  return filled.length > 0 && filled.every((text) => HEADER_WORDS.has(text));
};

/** A day's heading: a date, on its own or beside the sheet's own column word. */
const isDateRow = (row: PastedCell[], today: string) => {
  const filled = row.map((c) => clean(c.text)).filter(Boolean);
  if (filled.length === 0 || filled.length > 2) return false;
  if (dateScore(filled[0], today) < 1) return false;
  return filled.length === 1 || HEADER_WORDS.has(lower(filled[1]));
};

const eventOf = (text: string, index: EventIndex): { event: TaskDraft["event"]; title: string } => {
  const matched = matchEvent(text, index);
  if (matched) return { event: { eventId: matched, eventLabel: null }, title: text };
  const cut = text.indexOf(" - ");
  if (cut > 0 && cut <= 30) {
    const label = clean(text.slice(0, cut));
    const rest = clean(text.slice(cut + 3));
    /* "New brief - ..." names no client, so it stays internal. */
    if (label && rest && wordsOf(label).length > 0) return { event: { eventId: null, eventLabel: label.slice(0, LABEL_MAX) }, title: rest };
  }
  return { event: { eventId: null, eventLabel: null }, title: text };
};

/** What an Event column says, which is the event and nothing else. */
const eventInCell = (text: string, index: EventIndex): TaskDraft["event"] => {
  if (lower(text) === "internal") return { eventId: null, eventLabel: null };
  const same = index.filter((event) => event.name === lower(text));
  const id = same.length === 1 ? same[0].id : matchEvent(text, index);
  return id ? { eventId: id, eventLabel: null } : { eventId: null, eventLabel: text.slice(0, LABEL_MAX) };
};

/* A row that holds nothing but note text carries on from the row above: it
   becomes a task of its own, under the same event and the same people, unless a
   name of its own stands at one end of it. */
const noteOnlyDraft = (text: string, people: Person[], today: string, from: TaskDraft): TaskDraft => {
  let parts = text.split(/\s+-\s+/).map((part) => clean(part)).filter(Boolean);
  const due = dueFromText(text, today);
  let ids = from.assigneeIds;
  let unknown: string[] = [];
  let guessed: string[] = [];

  if (parts.length > 1 && dateScore(parts[parts.length - 1], today) === 1) parts = parts.slice(0, -1);
  for (const end of ["last", "first"] as const) {
    if (parts.length < 2) break;
    const at = end === "last" ? parts.length - 1 : 0;
    const read = readPeople(parts[at], people);
    if (read.ids.length > 0 && read.unknown.length === 0) {
      ids = read.ids;
      unknown = read.unknown;
      guessed = read.guessed;
      parts = end === "last" ? parts.slice(0, -1) : parts.slice(1);
      break;
    }
  }

  const title = clean(parts.join(" - ")).replace(/\s*[-–—]+$/, "") || text;
  return {
    key: newClientId(),
    include: true,
    event: from.event,
    title: title.slice(0, TITLE_MAX),
    assigneeIds: ids,
    unknownPeople: unknown,
    guessedPeople: guessed,
    due,
    status: statusFrom(text),
    note: ""
  };
};

/** Drafts for the pasted rows, in the order they were pasted. */
export function draftsFromCells(rows: PastedCell[][], options: TaskOptions, today: string): TaskDrafts {
  const kept = rows.filter((row) => row.some((cell) => clean(cell.text) !== ""));
  const index = indexEvents(options.events);
  const header = kept.find((row) => headerColumns(row));
  const columns = header
    ? headerColumns(header)!
    : guessColumns(kept.filter((row) => !isHeaderRow(row) && !isDateRow(row, today)), options.people, index, today);

  const drafts: TaskDraft[] = [];
  /* Note-only rows carry on from the last full row, not from one another. */
  let parent: TaskDraft | null = null;
  let dropped = 0;

  for (const row of kept) {
    if (row === header || isHeaderRow(row) || isDateRow(row, today)) continue;
    const at = (col: number | null) => (col === null ? "" : clean(row[col]?.text ?? ""));
    const titleText = at(columns.title);
    const peopleText = at(columns.people);
    const dueText = at(columns.due);
    const eventText = at(columns.event);
    const statusText = at(columns.status);
    /* Anything written in a Status column that is not one of our own words is worth keeping. */
    const ownStatus = STATUS_WORDS.has(lower(statusText)) || FINISHED_NOTE.test(statusText);
    const note = [ownStatus ? "" : statusText, ...columns.note.map((col) => at(col))].filter(Boolean).join(" · ");
    const done = row.some((cell) => cell.done) || FINISHED_NOTE.test(statusText);

    if (!titleText && !peopleText && !dueText && !note) continue;

    if (!titleText && !peopleText && note && parent) {
      if (drafts.length >= BATCH_MAX) {
        dropped += 1;
        continue;
      }
      const draft = noteOnlyDraft(note, options.people, today, parent);
      draft.include = !done && !FINISHED_NOTE.test(clean(note));
      drafts.push(draft);
      continue;
    }

    if (drafts.length >= BATCH_MAX) {
      dropped += 1;
      continue;
    }

    const text = titleText || note;
    if (!text) continue;
    const { event, title } = eventText ? { event: eventInCell(eventText, index), title: text } : eventOf(text, index);
    const read = readPeople(peopleText, options.people);
    const draft: TaskDraft = {
      key: newClientId(),
      include: !done && !FINISHED_NOTE.test(clean(note)),
      event,
      title: clean(title).slice(0, TITLE_MAX),
      assigneeIds: read.ids,
      unknownPeople: read.unknown,
      guessedPeople: read.guessed,
      due: dueFromText(dueText, today),
      status: lower(statusText) === lower(statusLabel("WAITING_CLIENT")) ? "WAITING_CLIENT" : statusFrom(note),
      note
    };
    drafts.push(draft);
    parent = draft;
  }

  return Object.assign(drafts, { dropped });
}
