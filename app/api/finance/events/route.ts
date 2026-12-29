import { prisma } from "../../../../lib/db";
import { claimsTotal } from "../../../../lib/claims";
import type { EventMoney } from "../../../../lib/event-money";
import { getRequestUser, requireMinLevel } from "../../../../lib/rbac-server";

/** What each event has cost so far, added up here so the page is not sent every claim. */
export async function GET(request: Request) {
  const { role } = await getRequestUser(request);
  if (!requireMinLevel(role, 2) && role !== "Accountant") {
    return new Response("Forbidden", { status: 403 });
  }

  const claimMoney = { status: true, rejectedAt: true, items: { select: { amount: true } } } as const;
  const [events, eventless] = await Promise.all([
    prisma.event.findMany({
      select: {
        id: true,
        eventName: true,
        companyName: true,
        phase: true,
        toDate: true,
        claims: { where: { deletedAt: null }, select: claimMoney },
        finances: { select: { quotedAmount: true, advancePaid: true, totalPaid: true } },
        sanctions: { select: { sanctionedAmount: true } }
      },
      orderBy: { toDate: "desc" }
    }),
    prisma.expenseClaim.findMany({ where: { eventId: null, deletedAt: null }, select: claimMoney })
  ]);

  /* claimsTotal leaves out rejected claims, so a rejected one is in neither figure. */
  const claimed = (claims: typeof eventless) => ({
    toApprove: claimsTotal(claims.filter((claim) => claim.status !== "ACTIVE")),
    approved: claimsTotal(claims.filter((claim) => claim.status === "ACTIVE"))
  });

  const lines = events.map(
    ({ claims, finances, sanctions, toDate, ...event }): EventMoney => ({
      ...event,
      toDate: toDate.toISOString(),
      ...claimed(claims),
      agreed: finances.reduce((sum, row) => sum + row.quotedAmount, 0),
      advance: finances.reduce((sum, row) => sum + row.advancePaid, 0),
      paid: finances.reduce((sum, row) => sum + row.totalPaid, 0),
      sanctioned: sanctions.reduce((sum, row) => sum + row.sanctionedAmount, 0)
    })
  );

  /* Deleting an event keeps its expenses. Without a line of their own they would drop out of
     the total here while still waiting to be approved in Expense Management. */
  if (eventless.length > 0) {
    lines.push({
      id: null,
      eventName: "No event",
      companyName: "",
      phase: "",
      toDate: null,
      ...claimed(eventless),
      agreed: 0,
      advance: 0,
      paid: 0,
      sanctioned: 0
    });
  }

  return Response.json(lines);
}
