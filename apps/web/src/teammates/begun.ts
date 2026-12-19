import type { Card, Starter } from "@grasp-os/shared/teammates";
import { useEffect, useEffectEvent } from "react";

import { ofTeammate, useKept } from "./kept.ts";
import { listsToReplace, listsUsed, priceTrouble } from "./price-trouble.ts";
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
export type Before = Pick<Asked, "key" | "teammateId">;

/** The name a request begun for a teammate is kept under. */
export const requestTo = (teammateId: string): string =>
  ofTeammate(teammateId, "request");

/** The name the one in place of another is kept under, apart from any new one. */
export const changeOf = ({ teammateId, key }: Before): string =>
  ofTeammate(teammateId, `change ${key}`);

/** The price lists of the last quote this tab saw that has its prices, to quote from again. */
export interface PriceLists {
  files: File[];
  /** When that quote was asked for. */
  at: string;
}

/** The name those are kept under. */
export const priceLists = (teammateId: string): string =>
  ofTeammate(teammateId, "price lists");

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
}: Pick<Card, "draftId" | "teammateId">): Before => ({
  teammateId,
  key: draftId,
});

const isText = /\.(?:csv|md|txt)$/iu;
/** A file that went with a request, as it was read. */
const fileOf = (name: string, excerpt: string): File =>
  new File([excerpt], isText.test(name) ? name : `${name}.txt`);

/** The files a quote took its prices from; nothing else that went with it, as that is its customer's alone. */
export const pricedFrom = (card: Pick<Card, "block" | "sources">): File[] =>
  listsUsed(card).flatMap(({ name, excerpt }) =>
    name === null ? [] : [fileOf(name, excerpt)]
  );

/** Keeps the price lists of a quote that has its prices, for the next one; the last asked for has the newest. */
export const usePriceLists = (card: Card): void => {
  const { teammateId, requestedAt } = card;
  const [kept, setKept] = useKept<PriceLists>(priceLists(teammateId));
  const files = pricedFrom(card);
  const isNewer =
    files.length > 0 && (kept === undefined || kept.at < requestedAt);
  const save = useEffectEvent(() => {
    setKept({ files, at: requestedAt }, true);
  });
  useEffect(() => {
    if (isNewer) {
      save();
    }
  }, [isNewer]);
};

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
