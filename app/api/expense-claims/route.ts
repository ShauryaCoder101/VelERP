import { prisma } from "../../../lib/db";
import { getRequestUser, requireMinLevel } from "../../../lib/rbac-server";
import { isUuid } from "../../../lib/client-id";
import { MAX_CLAIM_FILES } from "../../../lib/claims";
import { loadClaims, readAmountAndDate, readFiles, type FileInput } from "../../../lib/claim-store";

export async function GET(request: Request) {
  const { id: userId, role } = await getRequestUser(request);
  if (!userId) return new Response("Forbidden", { status: 403 });

  /* ?mine=1 is a person's own record. Without it, whoever approves expenses gets everybody's.
     ?event=<id> narrows either one to a single event. */
  const params = new URL(request.url).searchParams;
  const isManager = requireMinLevel(role, 2) || role === "Accountant";
  const eventId = params.get("event");
  return Response.json(
    await loadClaims({
      ...(isManager && params.get("mine") !== "1" ? {} : { userId }),
      ...(eventId ? { eventId } : {})
    })
  );
}

type ItemInput = { eventName: string; location: string; type: string; date: Date; amount: number };

/* Everything a person can change between two attempts, in an order-free form. */
const fingerprint = (claim: { eventId: string | null; items: ItemInput[]; attachments: FileInput[] }) =>
  JSON.stringify([
    claim.eventId,
    claim.items.map((i) => [i.eventName, i.location, i.type, i.date.getTime(), i.amount].join("|")).sort(),
    claim.attachments.map((f) => f.fileUrl).sort()
  ]);

export async function POST(request: Request) {
  const { role, id: userId } = await getRequestUser(request);
  if (!requireMinLevel(role, 3)) {
    return new Response("Forbidden", { status: 403 });
  }

  /* A truncated or non-JSON body is the client's mistake, not the server's.
     request.json() throwing used to surface as a 500, which told the person
     nothing and put a false alarm in the logs. */
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return Response.json({ error: "The claim could not be read. Please try submitting it again." }, { status: 400 });
  }

  /* The client sends the id so a retry after a failed POST lands on the SAME
     claim: the unique primary key turns the second attempt into a P2002 rather
     than a duplicate. Anything that is not a well-formed UUID is ignored and the
     database generates one, which is also what an old browser tab does - it
     sends no id at all. */
  const claimId: string | undefined = isUuid(body.id) ? body.id : undefined;

  if (!Array.isArray(body.items) || body.items.length === 0) {
    return Response.json({ error: "A claim needs at least one expense." }, { status: 400 });
  }

  const items: ItemInput[] = [];
  for (const raw of body.items) {
    const read = readAmountAndDate(raw);
    if ("problem" in read) return Response.json({ error: read.problem }, { status: 400 });
    items.push({
      eventName: String(raw.eventName ?? ""),
      location: String(raw.location ?? ""),
      type: String(raw.type ?? ""),
      ...read
    });
  }

  const attachments = readFiles(body.attachments);
  if ("problem" in attachments) return Response.json({ error: attachments.problem }, { status: 400 });
  if (attachments.length > MAX_CLAIM_FILES) {
    return Response.json(
      { error: `A claim can carry at most ${MAX_CLAIM_FILES} files. Please file the rest as a second claim.` },
      { status: 400 }
    );
  }

  const eventId: string | null = typeof body.eventId === "string" && body.eventId ? body.eventId : null;

  try {
    const claim = await prisma.expenseClaim.create({
      data: {
        ...(claimId ? { id: claimId } : {}),
        userId,
        eventId,
        items: { create: items },
        ...(attachments.length ? { attachments: { create: attachments } } : {})
      }
    });
    return Response.json(claim);
  } catch (error: any) {
    /* P2002 here means this exact claim id already exists, i.e. the first POST
       actually succeeded and only its response was lost. Hand back the claim
       that is already there so the retry is a no-op instead of a duplicate -
       but only if it belongs to the person retrying. */
    if (error?.code === "P2002" && claimId) {
      const existing = await prisma.expenseClaim.findUnique({
        where: { id: claimId },
        include: { items: true, attachments: { where: { removedAt: null } } }
      });
      if (existing && existing.userId === userId) {
        if (existing.deletedAt) {
          return Response.json(
            { error: "This claim was already filed and then deleted. Reload the page to file it again." },
            { status: 409 }
          );
        }
        /* The body just sent was NOT applied. If the person changed something between the
           two attempts (a corrected total, a different sheet) the page has to be told, or
           it reports a total that was never filed. An identical retry is just a success. */
        const { items: storedItems, attachments: storedFiles, ...claim } = existing;
        const same =
          fingerprint({ eventId: claim.eventId, items: storedItems, attachments: storedFiles }) ===
          fingerprint({ eventId, items, attachments });
        return Response.json(same ? claim : { ...claim, replayed: true });
      }
      return Response.json({ error: "That claim reference is already in use." }, { status: 409 });
    }
    if (error?.code === "P2003") {
      return Response.json({ error: "That event no longer exists. Reload the page and pick the event again." }, { status: 400 });
    }
    console.error("expense claim create failed", error);
    /* Never echo the driver's message: it carries table and column names. */
    return Response.json({ error: "The claim could not be saved. Please try again." }, { status: 500 });
  }
}
