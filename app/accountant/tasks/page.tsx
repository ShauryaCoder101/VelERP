import TaskList from "../../components/TaskList";
import { startFrom, type TaskSearch } from "../../../lib/tasks";

export default async function AccountantTasksPage({ searchParams }: { searchParams: Promise<TaskSearch> }) {
  const start = startFrom(await searchParams);
  return <TaskList key={JSON.stringify(start)} start={start} />;
}
