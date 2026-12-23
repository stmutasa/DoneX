"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import type { Project, Task } from "@/lib/types";
import { useNow } from "@/hooks/useNow";
import { cn } from "@/lib/utils";
import { Presence } from "@/components/ui/Presence";
import { IconChevronDown } from "@/components/ui/icons";
import { TaskItem } from "./TaskItem";

export function TaskList({
  tasks,
  projects,
  onOpen,
  showProject = true,
  attribution,
  className,
}: {
  tasks: Task[];
  projects: Project[];
  onOpen?: (task: Task) => void;
  showProject?: boolean;
  /** joint list: show who added each task, tinted with their chosen color */
  attribution?: { owner: string; partner: string; colors?: { owner?: string; partner?: string } };
  className?: string;
}) {
  // The rows say "Tomorrow" and "Overdue" as of when they are drawn.
  useNow();
  const byId = new Map(projects.map((p) => [p.id, p]));
  return (
    <ul className={cn("-mt-2 flow-root lg:-mt-1.5", className)}>
      <Presence>
        {tasks.map((task) => (
          <li key={task.id} className="leaves-row mt-2 lg:mt-1.5">
            <TaskItem
              task={task}
              project={task.projectId ? byId.get(task.projectId) : undefined}
              onOpen={onOpen}
              showProject={showProject}
              attribution={attribution}
            />
          </li>
        ))}
      </Presence>
    </ul>
  );
}

export function TaskGroup({
  title,
  count,
  tone = "default",
  collapsible = false,
  defaultCollapsed = false,
  children,
  action,
  className,
}: {
  title: string;
  count?: number;
  tone?: "default" | "danger" | "muted";
  collapsible?: boolean;
  defaultCollapsed?: boolean;
  children: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const Heading = collapsible ? "button" : "div";

  return (
    <section className={cn("mb-6", className)}>
      <Heading
        {...(collapsible
          ? {
              type: "button" as const,
              onClick: () => setCollapsed((c) => !c),
              "aria-expanded": !collapsed,
            }
          : {})}
        className={cn(
          "mb-2 flex w-full items-center gap-2 px-1 text-left",
          collapsible && "min-h-[32px]",
        )}
      >
        <h2
          className={cn(
            "text-[12px] font-semibold uppercase tracking-[0.08em]",
            tone === "danger" ? "text-danger" : tone === "muted" ? "text-faint" : "text-muted",
          )}
        >
          {title}
        </h2>
        {typeof count === "number" ? (
          <span className="text-[12px] font-medium text-faint">{count}</span>
        ) : null}
        {collapsible ? (
          <IconChevronDown
            className={cn(
              "h-3.5 w-3.5 text-faint transition-transform",
              collapsed && "-rotate-90",
            )}
          />
        ) : null}
        <span className="flex-1" />
        {action}
      </Heading>
      <Presence>
        {!collapsed ? (
          <div className="folds">
            <div className="min-w-0">{children}</div>
          </div>
        ) : null}
      </Presence>
    </section>
  );
}
