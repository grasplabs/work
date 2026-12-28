import type { RestsOn } from "@grasp-os/shared/work-knowledge";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

/** What something the brain holds rests on, in a word: people said it, a document says it, Grasp saw it in use, or a run did it. A piece of work's knowledge and the list of sources say it alike. */
export const restsOnKind: Readonly<Record<RestsOn, MessageDescriptor>> = {
  said: msg({
    message: "Said",
    context: "what something known rests on: people said it",
  }),
  written: msg({
    message: "Written",
    context: "what something known rests on: a document says it",
  }),
  seen: msg({
    message: "Seen",
    context: "what something known rests on: Grasp saw it in use",
  }),
  done: msg({
    message: "Done",
    context: "what something known rests on: it happened in a run",
  }),
};
