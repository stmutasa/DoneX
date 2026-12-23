/**
 * What a task and a note may hold, for every route that takes one in. A field
 * missing here is dropped without a word, so add new ones in this one place.
 */
import { z } from "zod";
import { NOTE_COLORS } from "@/lib/types";

/** Every task field but the title, which only an edit may leave out. */
export const taskFields = {
  notes: z.string().optional(),
  priority: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]).optional(),
  dueAt: z.string().nullable().optional(),
  dueKind: z.enum(["on", "by"]).optional(),
  allDay: z.boolean().optional(),
  projectId: z.string().nullable().optional(),
  tags: z.array(z.string()).optional(),
  parentId: z.string().nullable().optional(),
  recurrence: z
    .object({
      freq: z.enum(["daily", "weekly", "monthly", "yearly"]),
      interval: z.number().int().positive().optional(),
      byWeekday: z.array(z.number().int().min(0).max(6)).optional(),
      byMonthDay: z.number().int().min(1).max(31).optional(),
    })
    .nullable()
    .optional(),
  location: z
    .object({
      name: z.string().min(1).max(200),
      address: z.string().max(400),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    })
    .nullable()
    .optional(),
};

/** Who a shared task is for. */
export const assignedTo = z.enum(["owner", "partner"]).nullable().optional();

export const noteFields = {
  title: z.string().optional(),
  kind: z.enum(["note", "checklist"]).optional(),
  content: z.string().optional(),
  items: z.array(z.object({ id: z.string(), text: z.string(), done: z.boolean() })).optional(),
  color: z.enum(NOTE_COLORS).nullable().optional(),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional(),
};
