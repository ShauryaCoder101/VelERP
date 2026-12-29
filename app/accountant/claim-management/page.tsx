import ExpenseManagement, { type Show, type View } from "../../components/ExpenseManagement";

/* ?view=changes and ?show=pending are how the dashboard links straight to what it names. */
export default async function AccountantClaimManagementPage({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { view, show } = await searchParams;
  const start = {
    view: (["people", "changes"].find((key) => key === view) ?? "claims") as View,
    show: (["pending", "edited", "approved", "rejected", "deleted"].find((key) => key === show) ?? "all") as Show
  };
  return <ExpenseManagement key={JSON.stringify(start)} start={start} />;
}
