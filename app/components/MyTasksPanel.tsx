"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { compareTasks, formatDay, isClosed, isOverdue, type TaskListResponse, type TaskRow } from "../../lib/tasks";
import "./tasks.css";

export default function MyTasksPanel({ base = "" }: { base?: string }) {
  const [state, setState] = useState<{ day: string; mine: TaskRow[] } | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    fetch("/api/tasks")
      .then((response) => (response.ok ? response.json() : Promise.reject(new Error("no"))))
      .then((body: TaskListResponse) => {
        if (!live) return;
        const mine = body.tasks
          .filter((task) => !isClosed(task) && task.people.some((person) => person.id === body.me))
          .sort(compareTasks);
        setState({ day: body.day, mine });
      })
      .catch(() => live && setFailed(true));
    return () => {
      live = false;
    };
  }, []);

  return (
    <section className="panel">
      <div className="panel-header claims-header">
        <div>
          <h2>My tasks today</h2>
          {state ? <p className="muted">{state.mine.length} open</p> : null}
        </div>
        <Link href={`${base}/tasks?mine=1`} className="hover-text muted">
          Open the list →
        </Link>
      </div>
      <div className="panel-body">
        {failed ? (
          <p className="muted">Your tasks could not be loaded. Open the list to see them.</p>
        ) : !state ? (
          <div className="skeleton skeleton-text medium" />
        ) : state.mine.length === 0 ? (
          <div className="empty-state">Nothing is on your list today.</div>
        ) : (
          <ul className="tl-mine">
            {state.mine.slice(0, 6).map((task) => {
              const late = isOverdue(task, state.day);
              return (
                <li key={task.id}>
                  <span className="tl-mine-title">{task.title}</span>
                  <span className={late ? "tl-late" : "cell-meta"}>
                    {!task.due
                      ? "No deadline"
                      : late
                        ? `Late · ${formatDay(task.due, state.day).replace(",", "")}`
                        : task.due === state.day
                          ? "Today"
                          : formatDay(task.due, state.day).replace(",", "")}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
