/* The people, vendors and artists an event can be given, for the two forms that ask:
   Add Event and the event page's edit window. */

export type PickOption = {
  id: string;
  name: string;
  /** What tells two alike names apart: the designation, the trade, the place. Searchable. */
  note?: string;
};

export type EventChoices = { team: PickOption[]; vendors: PickOption[]; artists: PickOption[] };

const list = async (url: string): Promise<any[]> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return res.json();
};

const about = (...parts: (string | null | undefined)[]) =>
  parts.map((part) => part?.trim()).filter(Boolean).join(" · ") || undefined;

/** All three or nothing: a form showing two of the lists would look like the third is empty. */
export async function loadEventChoices(): Promise<EventChoices> {
  const [team, vendors, artists] = await Promise.all([list("/api/team"), list("/api/vendors"), list("/api/artists")]);
  return {
    team: team.map((t) => ({ id: t.id, name: t.name, note: about(t.designation) })),
    vendors: vendors.map((v) => ({ id: v.id, name: v.companyName, note: about(v.work, v.location) })),
    artists: artists.map((a) => ({ id: a.id, name: a.name, note: about(a.category, a.location) }))
  };
}
