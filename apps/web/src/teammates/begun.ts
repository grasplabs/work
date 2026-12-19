import type { Card, Starter } from "@grasp-os/shared/teammates";

import { ofTeammate, useKept } from "./kept.ts";
import type { Asked } from "./sending.ts";

// A request as it is being written: a new one in the box, or another in
// place of one that went before it, each kept apart until it is sent.

export interface Begun {
  to: string;
  subject: string;
  /** The person wrote these themselves: what is pasted changes them no more. */
  own: { to: boolean; subject: boolean };
  text: string;
  files: File[];
  times: boolean;
}

export const blank = (starter: Starter): Begun => ({
  to: "",
  subject: "",
  own: { to: false, subject: false },
  text: "",
  files: [],
  times: starter === "demos",
});

export const isBlank = ({ to, subject, text, files }: Begun): boolean =>
  to === "" && subject === "" && text === "" && files.length === 0;

/** The request another is written in place of. */
export type Before = Pick<Asked, "key" | "teammateId"> & {
  /** The names of the files with it that couldn't be read. */
  unreadable?: readonly string[];
};

/** The name a request begun for a teammate is kept under. */
export const requestTo = (teammateId: string): string =>
  ofTeammate(teammateId, "request");

/** The name the one in place of another is kept under, apart from any new one. */
export const changeOf = ({ teammateId, key }: Before): string =>
  ofTeammate(teammateId, `change ${key}`);

/** Whether another request is being written in place of `before`, the way to begin with what that asked, and to let go of it. */
export const useAnew = (
  before: Before
): {
  changing: boolean;
  begin: (
    asked: Pick<Asked, "files" | "subject" | "suggestTimes" | "task" | "to">
  ) => void;
  stop: () => void;
} => {
  const [begun, setBegun] = useKept<Begun>(changeOf(before));
  return {
    changing: begun !== undefined,
    begin: ({ to, subject, task, files, suggestTimes }) => {
      setBegun({
        to,
        subject,
        own: { to: true, subject: true },
        text: task,
        files: [...files],
        times: suggestTimes,
      });
    },
    stop: () => {
      setBegun(undefined);
    },
  };
};

/** What a draft's own change is kept under: it has no key here, as whoever asked may be someone else. */
export const beforeOf = ({
  teammateId,
  draftId,
  unreadableFiles,
}: Pick<Card, "draftId" | "teammateId"> &
  Partial<Pick<Card, "unreadableFiles">>): Before => ({
  teammateId,
  key: draftId,
  unreadable: unreadableFiles,
});

const isText = /\.(?:csv|md|txt)$/iu;

/** What was asked for a draft, to ask it in better words: with the files that went with it, as they were read, but for those it couldn't be priced from. */
export const askedFor = ({
  to,
  subject,
  task,
  sources,
  unreadableFiles,
}: Pick<
  Card,
  "sources" | "subject" | "task" | "to" | "unreadableFiles"
>): Parameters<ReturnType<typeof useAnew>["begin"]>[0] => ({
  to: to ?? "",
  subject,
  task,
  files: sources.flatMap(({ kind, name, excerpt }) =>
    kind === "reference" && name !== null && !unreadableFiles.includes(name)
      ? [new File([excerpt], isText.test(name) ? name : `${name}.txt`)]
      : []
  ),
  suggestTimes: false,
});
