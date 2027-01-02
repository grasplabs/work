import { z } from "zod";

import type { ChatId } from "./ids.ts";
import { teammateIdSchema, teammateText } from "./teammates.ts";
import type { Public } from "./teammates.ts";
import { isTimeZone, nextScheduledRun } from "./workflows.ts";

// A routine is a question a person asks one of their Souls at set times, in
// a chat of their own (core's chat/routines.ts). It names days and one local
// time, so it can ask at most once a day.

const daysSchema = z.enum([
  "weekdays",
  "daily",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
]);
export const routineDays = daysSchema.options;
export type RoutineDays = z.infer<typeof daysSchema>;

/** The days of each, as a cron expression has them. */
const cronDays: Record<RoutineDays, string> = {
  weekdays: "1-5",
  daily: "*",
  monday: "1",
  tuesday: "2",
  wednesday: "3",
  thursday: "4",
  friday: "5",
  saturday: "6",
  sunday: "0",
};

/** Longest name of a routine. */
export const routineNameMax = 60;

/** Longest question of a routine. */
export const routineTaskMax = 4000;

/** Most routines one person has switched on: each costs a question a day. */
export const routinesOnMax = 50;

const idSchema = z.uuidv4();

/** What a person says of a routine: `id` is its page's, so a repeat saves it once. */
export const routineSchema = z.strictObject({
  id: idSchema,
  teammateId: teammateIdSchema,
  name: teammateText(routineNameMax),
  /** The question, in the person's own words. */
  task: teammateText(routineTaskMax, true),
  days: daysSchema,
  /** Local time, `08:00`. */
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
  timeZone: z.string().max(64).refine(isTimeZone),
});
export type RoutineInput = z.infer<typeof routineSchema>;

export const routineInputs = {
  list: routineSchema.pick({ teammateId: true }),
  save: routineSchema,
  switch: z.strictObject({ id: idSchema, on: z.boolean() }),
  run: z.strictObject({ id: idSchema }),
  delete: z.strictObject({ id: idSchema }),
};

/** What a Soul does with a person's routines in a chat of theirs, at once or on their yes. */
export const routineActs = [
  "make",
  "change",
  "start",
  "stop",
  "delete",
] as const;

/** What a person has of a routine, without what became of it. */
const keptSchema = routineSchema.strip();

/**
 * What a person's yes is asked for (core's chat/routine-proposals.ts): the
 * routine as it is once they say yes, or, for one to delete, as it was.
 */
export const routineAskSchema = z.strictObject({
  id: idSchema,
  act: z.enum(routineActs),
  /** Whether its card may fold none of the brief away (`goalOf`). */
  whole: z.literal(true).optional(),
  /** The Soul's name, asked for anywhere but in the chat with it. */
  soul: z.string().optional(),
  /** As it is now, of one to change: its card shows what differs. */
  was: keptSchema.nullable(),
  routine: keptSchema.extend({
    /** None for one to make: it takes that of who says yes, as the form does. */
    timeZone: routineSchema.shape.timeZone.nullable(),
  }),
});
export type RoutineAsk = z.infer<typeof routineAskSchema>;

/** What became of it. */
export const routineAnswerSchema = routineAskSchema.extend({
  /** Whether it is done: on its person's yes, or at once as they asked for it. */
  yes: z.boolean(),
});
export type RoutineAnswer = z.infer<typeof routineAnswerSchema>;

/** What a brief opens with, which is all its card shows of a new one until a press. */
export const goalOf = (task: string): string => task.split("\n\n", 1)[0] ?? "";

/** Whether two say the same: what to ask, by which name, and when. */
export const saysTheSame = (
  one: RoutineAsk["routine"],
  other: RoutineAsk["routine"]
): boolean =>
  (["name", "task", "days", "time", "timeZone"] as const).every(
    (part) => one[part] === other[part]
  );

export interface Routine extends RoutineInput {
  on: boolean;
  /** The chat it last asked in, while that chat is there. */
  lastChatId: ChatId | null;
}

/** When a routine asks next, strictly after `after`: a time that never was is skipped. */
export const nextRoutineTime = (
  { days, time, timeZone }: Pick<RoutineInput, "days" | "time" | "timeZone">,
  after: Date
): Date | undefined => {
  const [hour, minute] = time.split(":").map(Number);
  return nextScheduledRun(
    { cron: `${minute} ${hour} * * ${cronDays[days]}`, timeZone },
    after,
    "skip"
  );
};

/** How a chat with a Soul stands for its person's Home: its answer waits unread, it stopped short of one, or it asks them something. */
export type ChatOutcome = "done" | "stopped" | "asks";

/** What a person's Home says of a routine: how its chat stands, or that it couldn't ask. */
export interface RoutineNews {
  routineId: string;
  teammateId: Public["teammateId"];
  name: string;
  /** When it answered, or was due (ISO 8601). */
  at: string;
  outcome:
    | { state: ChatOutcome; chatId: ChatId }
    /** `off`: it switched itself off. `code`: why it couldn't ask. */
    | { state: "refused"; code: string; off: boolean };
}

/** A person's own routines, which nobody else can read or change. */
export interface RoutinesApi {
  list: (input: z.infer<typeof routineInputs.list>) => Promise<Routine[]>;
  /** Makes it, or changes the one with its ID; one that is off stays off. */
  save: (input: RoutineInput) => Promise<void>;
  switch: (input: z.infer<typeof routineInputs.switch>) => Promise<void>;
  /**
   * Asks now, as it is kept and also while off; its next time stays. The
   * chat it asked in, or null where it couldn't yet: it is tried again.
   */
  run: (input: z.infer<typeof routineInputs.run>) => Promise<ChatId | null>;
  delete: (input: z.infer<typeof routineInputs.delete>) => Promise<void>;
}
