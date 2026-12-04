import { useLingui } from "@lingui/react/macro";

// Ported from grasplabs/ui Draft (src/components/draft/words.ts); to move
// into Damsko. The drafts' words for the email's frame and a reply, in the
// product's languages through Lingui (grasplabs/ui takes a catalogue
// through its GraspWords provider instead). Dates and times are written
// with Intl in the page's locale.

/** The words the frame, an email and a reply use. */
export interface DraftWords {
  frame: {
    dismiss: string;
    dismissed: string;
    restore: string;
    undo: string;
    working: string;
    failed: string;
    remove: (name: string) => string;
    you: string;
  };
  email: {
    kind: string;
    to: string;
    cc: string;
    bcc: string;
    subject: string;
    body: string;
    addCc: string;
    addPerson: string;
    send: string;
    attach: string;
    sent: string;
    time: (iso: string, timeZone: string | undefined) => string;
  };
  event: {
    kind: string;
    title: string;
    create: string;
    open: string;
    created: string;
    day: string;
    conflicts: string;
    busy: (name: string, from: string, to: string) => string;
    when: string;
    starts: string;
    ends: string;
    people: string;
    addPerson: string;
    call: string;
    place: string;
    description: string;
    addPlace: string;
    addDescription: string;
    time: (iso: string, timeZone: string | undefined) => string;
    span: (start: string, end: string, timeZone: string | undefined) => string;
    lasts: (
      start: string,
      minutes: number,
      timeZone: string | undefined
    ) => string;
  };
  eventChange: {
    kind: string;
    save: string;
    saved: string;
    was: string;
    added: string;
    removed: string;
  };
  task: {
    kind: string;
    title: string;
    add: string;
    added: string;
    due: string;
    people: string;
    addPerson: string;
    note: string;
    addDue: string;
    addNote: string;
    time: (iso: string, timeZone: string | undefined) => string;
    at: (iso: string, timeZone: string | undefined) => string;
    on: (date: string) => string;
  };
  message: {
    kind: string;
    to: string;
    text: string;
    send: string;
    sent: string;
    time: (iso: string, timeZone: string | undefined) => string;
  };
  reply: {
    kind: string;
    send: string;
    sent: string;
    wrote: (name: string, iso: string, timeZone: string | undefined) => string;
  };
}

/** The drafts' words in the page's language. */
export const useDraftWordsAll = (): DraftWords => {
  const { t, i18n } = useLingui();
  // A 24-hour clock keeps its two digits ("09:30"); a 12-hour one drops the
  // leading nought ("9:30 AM"), as each writes its times.
  const twelve =
    new Intl.DateTimeFormat(i18n.locale, { hour: "numeric" }).resolvedOptions()
      .hour12 === true;
  const clock = (iso: string, timeZone: string | undefined) =>
    new Intl.DateTimeFormat(i18n.locale, {
      hour: twelve ? "numeric" : "2-digit",
      minute: "2-digit",
      timeZone,
    }).format(new Date(iso));
  const day = (iso: string, timeZone: string | undefined) =>
    new Intl.DateTimeFormat(i18n.locale, {
      weekday: "short",
      day: "numeric",
      month: "short",
      timeZone,
    }).format(new Date(iso));
  return {
    frame: {
      dismiss: t({ message: "Discard", context: "a draft: throw it away" }),
      dismissed: t`Draft discarded`,
      restore: t({
        message: "Restore",
        context: "a discarded draft: bring it back",
      }),
      undo: t({ message: "Undo", context: "takes a sent reply back" }),
      working: t({
        message: "Working",
        context: "a draft's main action is under way",
      }),
      failed: t({
        message: "Try again",
        context: "a draft's main action failed",
      }),
      remove: (name) => t`Remove ${name}`,
      you: t({ message: "You", context: "the person looking, in a draft" }),
    },
    email: {
      kind: t({ message: "Email", context: "a draft's kind" }),
      to: t({ message: "To", context: "an email's addressees" }),
      cc: "Cc",
      bcc: "Bcc",
      subject: t({ message: "Subject", context: "an email's subject" }),
      body: t({ message: "Message", context: "an email's body" }),
      addCc: "Cc / Bcc",
      addPerson: t({
        message: "Add someone",
        context: "a field to add a person to a draft",
      }),
      send: t({ message: "Send", context: "sends a drafted reply" }),
      attach: t`Attach a file`,
      sent: t({ message: "Sent", context: "a drafted reply went out" }),
      time: clock,
    },
    event: {
      kind: t({ message: "Event", context: "a draft's kind" }),
      title: t`Event name`,
      create: t`Create event`,
      open: t`Open in calendar`,
      created: t`Added to the calendar`,
      day: t`The day, with everyone's busy time`,
      conflicts: t`Conflicts`,
      busy: (name, from, to) => t`${name}: busy ${from} to ${to}`,
      when: t({ message: "When", context: "an event's time" }),
      starts: t({ message: "Starts", context: "an event's start" }),
      ends: t({ message: "Ends", context: "an event's end" }),
      people: t({ message: "People", context: "an event's guests" }),
      addPerson: t({
        message: "Add someone",
        context: "a field to add a person to a draft",
      }),
      call: t`Video call`,
      place: t({ message: "Place", context: "where an event is" }),
      description: t({ message: "Description", context: "an event's notes" }),
      addPlace: t`Add a place`,
      addDescription: t`Add a description`,
      time: clock,
      span: (start, end, timeZone) => {
        const on = day(start, timeZone);
        const from = clock(start, timeZone);
        const to = clock(end, timeZone);
        return `${on} · ${from} → ${to}`;
      },
      lasts: (start, minutes, timeZone) => {
        const from = clock(start, timeZone);
        const hours = Math.floor(minutes / 60);
        const rest = minutes % 60;
        if (hours === 0) {
          return t`${from} · ${rest} min`;
        }
        return rest === 0
          ? t`${from} · ${hours} h`
          : t`${from} · ${hours} h ${rest} min`;
      },
    },
    eventChange: {
      kind: t`Event change`,
      save: t`Save changes`,
      saved: t`Event updated`,
      was: t({ message: "Was", context: "an event's value before a change" }),
      added: t({ message: "New", context: "a guest a change adds" }),
      removed: t({ message: "Removed", context: "a guest a change takes off" }),
    },
    task: {
      kind: t({ message: "Task", context: "a draft's kind" }),
      title: t`Task name`,
      add: t`Add task`,
      added: t`Added to your tasks`,
      due: t({ message: "Due", context: "when a task is due" }),
      people: t({ message: "Who", context: "who does a task" }),
      addPerson: t({
        message: "Add someone",
        context: "a field to add a person to a draft",
      }),
      note: t({ message: "Note", context: "a task's note" }),
      addDue: t`Add a due date`,
      addNote: t`Add a note`,
      time: clock,
      at: (iso, timeZone) => `${day(iso, timeZone)} · ${clock(iso, timeZone)}`,
      on: (date) => day(`${date}T00:00:00Z`, "UTC"),
    },
    message: {
      kind: t({
        message: "Message",
        context: "a draft's kind: a chat message",
      }),
      to: t({ message: "To", context: "where a chat message goes" }),
      text: t({ message: "Message", context: "a chat message's words" }),
      send: t`Send message`,
      sent: t({ message: "Sent", context: "a drafted chat message went out" }),
      time: clock,
    },
    reply: {
      kind: t({
        message: "Reply",
        context: "a draft's kind: a reply in a thread",
      }),
      send: t`Send reply`,
      sent: t`Reply sent`,
      wrote: (name, iso, timeZone) => {
        const on = day(iso, timeZone);
        const at = clock(iso, timeZone);
        return t`${name} wrote on ${on}, ${at}`;
      },
    },
  };
};
