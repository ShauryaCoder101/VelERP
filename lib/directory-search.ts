/* Search and filters for the vendor and artist lists.
 *
 * Location and type of work are typed by hand, so the same thing is stored many ways:
 * "Rajasthan" and "RAJASTHAN", "Bangalore" and "Bengaluru", or a full street address that
 * ends in "New Delhi 110063". A dropdown of the raw values would list each spelling
 * separately and miss most of the matches, so places and kinds of work are recognised here
 * and the raw text is only used when nothing is recognised. */

export type DirectoryEntry = {
  id: string;
  name: string;
  location: string;
  /** Vendor.work or Artist.category. */
  kind: string;
  status: "Active" | "Inactive";
  addedBy: string;
  /** Average rating, or null when nobody has rated yet. */
  rating: number | null;
  /** Everything else the search box should look through. */
  text: string[];
  phone: string;
};

export type KindGroup = [label: string, pattern: RegExp];

export type DirectoryFilters = {
  query: string;
  location: string;
  kind: string;
  status: string;
  rating: string;
  addedBy: string;
  sort: string;
};

export const NO_FILTERS: DirectoryFilters = {
  query: "",
  location: "",
  kind: "",
  status: "",
  rating: "",
  addedBy: "",
  sort: "newest"
};

export const NOT_FILLED = "Not filled in";
export const OTHER = "Other";

/* Lower case, no accents, single spaces. */
export const normalize = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const SOCIAL_SITE = /^(?:[\w-]+\.)*(?:instagram|facebook|fb|youtube|youtu|twitter|x|linkedin|threads|tiktok|snapchat|telegram|t|spotify|soundcloud|linktr)\.(?:com|net|be|me|ee)$/i;

/* The part of a link that says whose it is: their own site, or their page on a shared one.
   "instagram.com" itself must not be searched: it contains "agra" and "ram", so those would
   find every artist with an Instagram link. */
export const linkText = (value: string) =>
  value.replace(/(?:https?:\/\/|www\.)\S*|[\w-]+(?:\.[\w-]+)+(?:\/\S*)?/gi, (url) => {
    const [host, ...path] = url.replace(/^https?:\/\//i, "").replace(/[?#].*$/, "").split("/");
    const page = path.join("/");
    return SOCIAL_SITE.test(host) ? page : `${host.replace(/^www\./i, "")} ${page}`.trim();
  });

/* ── Places ─────────────────────────────────────────────────────────────── */

const NCR = "Delhi NCR";

/* [name, other spellings, wider areas it belongs to] */
const CITIES: [string, string[], string[]][] = [
  ["Mumbai", ["bombay"], ["Maharashtra"]],
  ["Pune", ["poona"], ["Maharashtra"]],
  ["Thane", [], ["Maharashtra"]],
  ["Nagpur", [], ["Maharashtra"]],
  ["Nashik", ["nasik"], ["Maharashtra"]],
  ["Lonavala", ["lonavla"], ["Maharashtra"]],
  ["Delhi", [], [NCR]],
  ["Noida", [], ["Uttar Pradesh", NCR]],
  ["Ghaziabad", [], ["Uttar Pradesh", NCR]],
  ["Gurugram", ["gurgaon"], ["Haryana", NCR]],
  ["Faridabad", [], ["Haryana", NCR]],
  ["Meerut", ["meerat"], ["Uttar Pradesh"]],
  ["Lucknow", [], ["Uttar Pradesh"]],
  ["Kanpur", [], ["Uttar Pradesh"]],
  ["Agra", [], ["Uttar Pradesh"]],
  ["Varanasi", ["banaras", "benares"], ["Uttar Pradesh"]],
  ["Prayagraj", ["allahabad"], ["Uttar Pradesh"]],
  ["Jaipur", [], ["Rajasthan"]],
  ["Udaipur", [], ["Rajasthan"]],
  ["Jodhpur", [], ["Rajasthan"]],
  ["Jaisalmer", [], ["Rajasthan"]],
  ["Nathdwara", ["nathdawara"], ["Rajasthan"]],
  ["Ajmer", [], ["Rajasthan"]],
  ["Pushkar", [], ["Rajasthan"]],
  ["Kota", [], ["Rajasthan"]],
  ["Bikaner", [], ["Rajasthan"]],
  ["Bengaluru", ["bangalore", "banglore", "bengalore"], ["Karnataka"]],
  ["Mysuru", ["mysore"], ["Karnataka"]],
  ["Mangaluru", ["mangalore"], ["Karnataka"]],
  ["Chennai", ["madras"], ["Tamil Nadu"]],
  ["Coimbatore", [], ["Tamil Nadu"]],
  ["Madurai", [], ["Tamil Nadu"]],
  ["Hyderabad", ["secunderabad"], ["Telangana"]],
  ["Visakhapatnam", ["vizag"], ["Andhra Pradesh"]],
  ["Vijayawada", [], ["Andhra Pradesh"]],
  ["Kochi", ["cochin", "ernakulam"], ["Kerala"]],
  ["Thiruvananthapuram", ["trivandrum"], ["Kerala"]],
  ["Kozhikode", ["calicut"], ["Kerala"]],
  ["Munnar", [], ["Kerala"]],
  ["Kolkata", ["calcutta"], ["West Bengal"]],
  ["Siliguri", [], ["West Bengal"]],
  ["Darjeeling", [], ["West Bengal"]],
  ["Guwahati", [], ["Assam"]],
  ["Shillong", [], ["Meghalaya"]],
  ["Bhubaneswar", [], ["Odisha"]],
  ["Patna", [], ["Bihar"]],
  ["Ranchi", [], ["Jharkhand"]],
  ["Jamshedpur", [], ["Jharkhand"]],
  ["Raipur", [], ["Chhattisgarh"]],
  ["Dehradun", [], ["Uttarakhand"]],
  ["Rishikesh", [], ["Uttarakhand"]],
  ["Haridwar", [], ["Uttarakhand"]],
  ["Mussoorie", [], ["Uttarakhand"]],
  ["Nainital", [], ["Uttarakhand"]],
  ["Chandigarh", [], []],
  ["Mohali", [], ["Punjab"]],
  ["Ludhiana", [], ["Punjab"]],
  ["Amritsar", [], ["Punjab"]],
  ["Jalandhar", [], ["Punjab"]],
  ["Shimla", [], ["Himachal Pradesh"]],
  ["Manali", [], ["Himachal Pradesh"]],
  ["Dharamshala", ["dharamsala"], ["Himachal Pradesh"]],
  ["Srinagar", [], ["Jammu & Kashmir"]],
  ["Ahmedabad", ["amdavad"], ["Gujarat"]],
  ["Surat", [], ["Gujarat"]],
  ["Vadodara", ["baroda"], ["Gujarat"]],
  ["Rajkot", [], ["Gujarat"]],
  ["Indore", [], ["Madhya Pradesh"]],
  ["Bhopal", [], ["Madhya Pradesh"]],
  ["Gwalior", [], ["Madhya Pradesh"]],
  ["Panaji", ["panjim"], ["Goa"]]
];

/* [name, other spellings] */
const AREAS: [string, string[]][] = [
  [NCR, ["ncr"]],
  ["Andhra Pradesh", []],
  ["Assam", []],
  ["Bihar", []],
  ["Chhattisgarh", []],
  ["Goa", []],
  ["Gujarat", []],
  ["Haryana", []],
  ["Himachal Pradesh", ["himachal"]],
  ["Jammu & Kashmir", ["jammu", "kashmir"]],
  ["Jharkhand", []],
  ["Karnataka", []],
  ["Kerala", []],
  ["Madhya Pradesh", []],
  ["Maharashtra", []],
  ["Meghalaya", []],
  ["Odisha", ["orissa"]],
  ["Punjab", []],
  ["Rajasthan", []],
  ["Sikkim", []],
  ["Tamil Nadu", ["tamilnadu"]],
  ["Telangana", []],
  ["Uttar Pradesh", []],
  ["Uttarakhand", []],
  ["West Bengal", []]
];

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const wholeWord = (names: string[], after = "") =>
  new RegExp(`\\b(${names.map((n) => escapeRegExp(normalize(n))).join("|")})\\b${after}`);

/* "Old Madras Road, Bengaluru" is not in Chennai. */
const NOT_A_ROAD = "(?! (road|rd|colony|highway|expressway|bypass|marg|street|gate)\\b)";

const CITY_RULES = CITIES.map(([name, spellings, areas]) => ({
  name,
  spellings,
  areas,
  pattern: wholeWord([name, ...spellings]),
  itself: wholeWord([name, ...spellings], NOT_A_ROAD)
}));
const AREA_RULES = AREAS.map(([name, spellings]) => ({ name, spellings, pattern: wholeWord([name, ...spellings]) }));
const AREA_NAMES = new Set(AREAS.map(([name]) => name));

/* Every place a typed location belongs to: "Delhi & Mumbai" is both cities and both areas. */
export const placesOf = (location: string): { labels: string[]; spellings: string[] } => {
  const text = normalize(location);
  if (!text) return { labels: [NOT_FILLED], spellings: [] };
  const labels = new Set<string>();
  const spellings = new Set<string>();
  const named = CITY_RULES.filter((city) => city.pattern.test(text));
  const certain = named.filter((city) => city.itself.test(text));
  /* With only a road name to go on, the road's city is still the best guess. */
  for (const city of certain.length ? certain : named) {
    labels.add(city.name);
    city.areas.forEach((area) => labels.add(area));
    [city.name, ...city.spellings].forEach((s) => spellings.add(s));
  }
  for (const area of AREA_RULES) {
    if (!area.pattern.test(text)) continue;
    labels.add(area.name);
    if (area.name !== NCR) [area.name, ...area.spellings].forEach((s) => spellings.add(s));
  }
  if (labels.size === 0) {
    /* Not a place this file knows: offer it as typed, so it can still be picked. */
    const own = text.replace(/\b[a-z]/g, (c) => c.toUpperCase());
    labels.add(own.length > 40 ? `${own.slice(0, 39)}…` : own);
  }
  return { labels: [...labels], spellings: [...spellings] };
};

/* ── Kinds of work ──────────────────────────────────────────────────────── */

/* Patterns run on normalized text, spelling mistakes seen in the data included. One vendor
   can be in several groups ("Sound, Light, Led & Fabrication"). */
export const VENDOR_KINDS: KindGroup[] = [
  ["Agencies & campaigns", /\bagency\b|\bagencies\b|campaign/],
  ["Artists & performers", /artist|singer|composer|\bbands?\b|danc|dhol|anchor|emcee|\bmc\b|\bdjs?\b|comedian|magician|musician|performer/],
  ["Branding & printing", /brand|print|signage|standee|hoarding|\bflex\b|\bflags?\b/],
  ["Catering & food", /cater|\bfood\b|beverage/],
  ["Decor", /decor|flower|florist/],
  ["Digital & web", /digital|website|web design|software|\bapps?\b/],
  ["Fabrication", /fabricat/],
  ["Gifting & merchandise", /gift|voucher|collateral|t-?\s?shirt|merchandi|troph/],
  ["Influencers", /influenc|infulanc|content creator|blogger/],
  ["Licences & permissions", /licen[cs]|permission/],
  ["Manpower", /manpower|staffing|hostess|bouncer|security|umpire|umire|scorer/],
  ["Photography & video", /photo|video|cinemat|\bshoots?\b|\bdrones?\b|live stream/],
  ["Sound, light & LED", /\bsound\b|\blights?\b|lighting|\bled\b|truss|\bslv\b|audio|technicals?\b/],
  ["Travel & transport", /travel|\btours?\b|taxi|\bcabs?\b|transport|logistic/],
  ["Venues", /venue|stadium|\bpub\b|hotel|resort|banquet/]
];

export const ARTIST_KINDS: KindGroup[] = [
  ["Bands & live music", /\bbands?\b|live music|instrument|intrument|musician/],
  ["Comedians", /comed|stand-?\s?up/],
  ["Dancers", /danc|choreograph/],
  ["DJs", /\bdjs?\b/],
  ["Hosts & anchors", /anchor|\bhosts?\b|emcee|\bmc\b/],
  ["Magicians & acts", /magic|\bmentalist|illusion|acrobat/],
  ["Singers", /singer|singing|vocal/],
  ["Speakers", /speaker|motivational/]
];

export const kindsOf = (kind: string, groups: KindGroup[]): string[] => {
  const text = normalize(kind);
  if (!text) return [NOT_FILLED];
  const labels = groups.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
  return labels.length ? labels : [OTHER];
};

/* ── Index, options, filtering ──────────────────────────────────────────── */

type Indexed = { entry: DirectoryEntry; places: string[]; kinds: string[]; haystack: string; hidden: string[]; digits: string };

export const indexEntries = (entries: DirectoryEntry[], groups: KindGroup[]): Indexed[] =>
  entries.map((entry) => {
    const { labels, spellings } = placesOf(entry.location);
    /* Typing "rajasthan" should also find the Udaipur vendors. "Delhi NCR" is added only as
       "ncr", or a search for "delhi" would bring in everyone in Noida and Gurugram. */
    const areas = labels.filter((label) => AREA_NAMES.has(label)).map((label) => (label === NCR ? "ncr" : label));
    return {
      entry,
      places: labels,
      kinds: kindsOf(entry.kind, groups),
      haystack: normalize([entry.name, entry.location, entry.kind, ...entry.text].join(" \n ")),
      /* Words that are not on screen: they make "bangalore" find a vendor saved as "Bengaluru". */
      hidden: normalize([...spellings, ...areas].join(" ")).split(" ").filter((word) => word.length > 1),
      digits: entry.phone.replace(/\D/g, "")
    };
  });

export type Option = { value: string; count: number };

const byLabel = (a: Option, b: Option) => {
  /* The catch-all choices read best at the end. */
  const last = (o: Option) => (o.value === NOT_FILLED ? 2 : o.value === OTHER ? 1 : 0);
  return last(a) - last(b) || a.value.localeCompare(b.value);
};

const countLabels = (labels: string[][]): Option[] => {
  const counts = new Map<string, number>();
  labels.forEach((list) => list.forEach((label) => counts.set(label, (counts.get(label) ?? 0) + 1)));
  return [...counts].map(([value, count]) => ({ value, count })).sort(byLabel);
};

export const directoryOptions = (indexed: Indexed[]) => {
  const places = countLabels(indexed.map((i) => i.places));
  return {
    cities: places.filter((o) => !AREA_NAMES.has(o.value)),
    areas: places.filter((o) => AREA_NAMES.has(o.value)),
    kinds: countLabels(indexed.map((i) => i.kinds)),
    addedBy: countLabels(indexed.map((i) => [i.entry.addedBy || NOT_FILLED]))
  };
};

/* Hidden words need a whole word or a good start of one. Otherwise "ram" would find everyone
   in Gurgaon ("Gurugram") and nobody could see why. */
const matchesHidden = (item: Indexed, word: string) =>
  item.hidden.some((hidden) => hidden === word || (word.length >= 4 && hidden.startsWith(word)));

/* Beside other words, only a longer number is a phone number: the 9 in "studio 9" is in almost
   everyone's. */
const matchesPhone = (item: Indexed, word: string) => /^\d[\d-]{3,}$/.test(word) && item.digits.includes(word.replace(/-/g, ""));

const matchesQuery = (item: Indexed, query: string) => {
  /* A site typed on its own is still searched for, or it would match every artist. */
  const text = normalize(linkText(query)) || normalize(query);
  if (!text) return true;
  /* A phone number is one thing however it is spaced: "+91 98765-43210". The country code
     is dropped because most numbers here were saved without it. */
  if (/^[+\d][\d\s()+-]*$/.test(text)) {
    const digits = text.replace(/\D/g, "");
    const local = digits.length > 10 ? digits.slice(-10) : digits;
    if (item.digits.includes(local)) return true;
  }
  /* Every word must appear somewhere, in any order: "delhi photo" finds Delhi photographers. */
  return text
    .split(/[\s,;&]+/)
    .map((word) => word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ""))
    .filter(Boolean)
    .every((word) => item.haystack.includes(word) || matchesHidden(item, word) || matchesPhone(item, word));
};

const matchesRating = (rating: number | null, wanted: string) => {
  if (!wanted) return true;
  if (wanted === "none") return rating === null;
  return rating !== null && rating >= Number(wanted);
};

/* Ids in the order they should be shown. `entries` arrive newest first. */
export const filterDirectory = (indexed: Indexed[], filters: DirectoryFilters): string[] => {
  const found = indexed.filter(
    (item) =>
      matchesQuery(item, filters.query) &&
      (!filters.location || item.places.includes(filters.location)) &&
      (!filters.kind || item.kinds.includes(filters.kind)) &&
      (!filters.status || item.entry.status === filters.status) &&
      (!filters.addedBy || (item.entry.addedBy || NOT_FILLED) === filters.addedBy) &&
      matchesRating(item.entry.rating, filters.rating)
  );
  const name = (item: Indexed) => item.entry.name.trim();
  if (filters.sort === "name") found.sort((a, b) => name(a).localeCompare(name(b), undefined, { sensitivity: "base" }));
  if (filters.sort === "name-desc") found.sort((a, b) => name(b).localeCompare(name(a), undefined, { sensitivity: "base" }));
  if (filters.sort === "rating") found.sort((a, b) => (b.entry.rating ?? -1) - (a.entry.rating ?? -1));
  return found.map((item) => item.entry.id);
};
