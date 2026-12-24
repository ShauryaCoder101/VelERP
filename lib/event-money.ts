/** One event's line on the Finance page, as GET /api/finance/events sends it. */
export type EventMoney = {
  /** Null on the one line for expenses that belong to no event. */
  id: string | null;
  eventName: string;
  companyName: string;
  phase: string;
  toDate: string | null;
  /** Expense claims, deleted ones left out. */
  toApprove: number;
  approved: number;
  /** Vendor payments: what was negotiated, the advance, and all that has been paid. */
  agreed: number;
  advance: number;
  paid: number;
  /** Set aside for team members to spend. */
  sanctioned: number;
};

/** The same sum the event's own page shows under "To Be Done". */
export const leftToPay = (event: Pick<EventMoney, "agreed" | "paid">) => Math.max(0, event.agreed - event.paid);

export const hasMoney = (event: EventMoney) =>
  event.toApprove + event.approved + event.agreed + event.advance + event.paid + event.sanctioned > 0;
