import type { Card, Starter } from "@grasp-os/shared/teammates";

import { isAddress } from "../home/home-recipients.ts";
import type { Attached } from "./files.ts";
import { ofTeammate, useKept } from "./kept.ts";
import { listsToReplace, priceTrouble } from "./price-trouble.ts";
import type { Sender } from "./request-words.ts";
import type { Asked } from "./sending.ts";

// A request as it is being written: a new one in the box, or another in
// place of one that went before it, each kept apart until it is sent.

export interface Begun {
  to: string;
  subject: string;
  /** The person wrote these themselves: what is pasted changes them no more. */
  own: { to: boolean; subject: boolean };
  text: string;
  files: Attached[];
  times: boolean;
  /** Whom the message says it is from, where that isn't whom the person said it goes to, until they choose. */
  sender?: Sender;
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

/** The files of a request once it goes to `next`: those not said yet for whom are for the address that stood there, unless it was still being typed. */
export const bound = (
  { files, to }: Pick<Begun, "files" | "to">,
  next: string
): Attached[] =>
  next !== to && next.slice(0, -1) !== to && isAddress(to.trim())
    ? files.map(({ file, whom = to.trim().toLowerCase() }) => ({ file, whom }))
    : files;

/** The files that go with a request, and those left out as they were added for another address. */
export const filesOf = ({
  files,
  to,
}: Pick<Begun, "files" | "to">): { along: File[]; out: File[] } => {
  const now = to.trim().toLowerCase();
  const isOut = ({ whom }: Attached) =>
    whom !== undefined && whom !== now && isAddress(now);
  return {
    along: files.filter((each) => !isOut(each)).map(({ file }) => file),
    out: files.filter(isOut).map(({ file }) => file),
  };
};

/** The request another is written in place of. */
export type Before = Pick<Asked, "key" | "teammateId">;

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
        files: files.map((file) => ({ file })),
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
}: Pick<Card, "draftId" | "teammateId">): Before => ({
  teammateId,
  key: draftId,
});

const isText = /\.(?:csv|md|txt)$/iu;
/** A file that went with a request, as it was read. */
const fileOf = (name: string, excerpt: string): File =>
  new File([excerpt], isText.test(name) ? name : `${name}.txt`);

/** What was asked for a draft, to ask it in better words: with the files that went with it, as they were read, but for a price list that is no use as it is. */
export const askedFor = (
  card: Card
): Parameters<ReturnType<typeof useAnew>["begin"]>[0] => {
  const { to, subject, task, sources } = card;
  const trouble = priceTrouble(card);
  const useless = trouble === undefined ? [] : listsToReplace(card, trouble);
  return {
    to: to ?? "",
    subject,
    task,
    files: sources
      .filter(({ kind }) => kind === "reference")
      .flatMap(({ name, excerpt }, at) =>
        name === null || useless.includes(at) ? [] : [fileOf(name, excerpt)]
      ),
    suggestTimes: false,
  };
};
