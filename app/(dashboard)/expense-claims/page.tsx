import ExpenseClaims from "../../components/ExpenseClaims";

/* ?view=mine opens My expenses. It is read here, on the server, so the first render already
   has it: reading it in the client with useSearchParams would need a Suspense boundary at
   build time, and reading it from window would be a hydration mismatch. */
export default async function ExpenseClaimsPage({ searchParams }: { searchParams: Promise<{ view?: string | string[] }> }) {
  const { view } = await searchParams;
  const asked = Array.isArray(view) ? view[0] : view;
  return <ExpenseClaims initialView={asked === "mine" ? "mine" : "file"} />;
}
