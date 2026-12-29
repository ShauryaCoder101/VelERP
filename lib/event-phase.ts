/* The phases an event moves through. Every screen that shows, groups or offers them reads
   this list, so a new one cannot be mislabelled on the screen somebody forgot. */

const PHASES = {
  IDEATION: { label: "Ideation", color: "#b6b6bd" },
  PITCHING: { label: "Pitching", color: "#82828c" },
  BIDDING: { label: "Bidding", color: "#5c5c66" },
  PREPARATION: { label: "Preparation", color: "#42424a" },
  ONGOING: { label: "Ongoing", color: "#ed3039" },
  FINISHED: { label: "Finished", color: "#0f0f12" },
  ON_HOLD: { label: "On hold", color: "#6b6b75" },
  LOST: { label: "Lost", color: "#9a9aa3" }
} as const;

export type EventPhase = keyof typeof PHASES;

/** In the order the dropdowns offer them. */
export const EVENT_PHASES = Object.keys(PHASES) as EventPhase[];

/** In the order the boards show them: what is running first, what is over last. */
export const BOARD_PHASES: EventPhase[] = [
  "ONGOING",
  "PREPARATION",
  "BIDDING",
  "PITCHING",
  "IDEATION",
  "ON_HOLD",
  "FINISHED",
  "LOST"
];

export const phaseLabel = (phase: string): string => PHASES[phase as EventPhase]?.label ?? phase;
export const phaseColor = (phase: string): string => PHASES[phase as EventPhase]?.color ?? "#b6b6bd";

/** Nothing more is going to happen on it. An event on hold can still come back. */
export const isOver = (phase: string): boolean => phase === "FINISHED" || phase === "LOST";
