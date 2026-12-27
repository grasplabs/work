import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ChatDocumentWritten } from "@grasp-os/shared/chat-task";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Markdown } from "@grasp-os/ui/components/markdown";
import { toast } from "@grasp-os/ui/components/toast";
import {
  FileDocIcon,
  FileIcon,
  FilePdfIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
import { media, size } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import {
  exportAs,
  fileNameOf,
  withoutTitleLine,
} from "../../export/export-file.tsx";
import type { ExportFormat } from "../../export/export-file.tsx";
import { AnswerLinks } from "../thread/answer-words.tsx";
import {
  citedAnswer,
  linesOf,
  withAddresses,
} from "../thread/web-citations.ts";
import type { FoundPages } from "../thread/web-citations.ts";
import { Citations } from "../thread/web-sources.tsx";
import { OpeningPreview, planButton } from "./app-plan-card.tsx";
import { ChatCard } from "./chat-card.tsx";

// The document work ends in (`writeDocument`), as a card in its answer: its
// title and the start of it. It opens to be read whole, by the rules an
// answer's words are drawn by (its links ask first), and is saved as a file.

const styles = stylex.create({
  // A page's width, as a skill opens (brain/skill-doc-dialog.tsx).
  page: {
    width: {
      default: `min(40rem, 100% - 2 * ${size.dialogGutter})`,
      [media.maxSm]: "100%",
    },
  },
});

type Reply = Extract<ChatMessage, { role: "assistant" }>;
type Result = Extract<ChatMessage, { role: "result" }>;

/**
 * The documents an answer wrote, by its `replies` and the `results` of
 * their calls: one of each title, as it was written last. A call that has
 * no result of its own response, or a failed one, wrote nothing: a stop
 * may have cut it off halfway, and another response may have used the
 * same call ID.
 */
export const documentsIn = (
  replies: readonly Pick<Reply, "id" | "documents" | "tools" | "code">[],
  results: readonly Pick<Result, "id" | "callId" | "failed">[]
): ChatDocumentWritten[] => {
  const latest = new Map<string, ChatDocumentWritten>();
  for (const [at, { id, documents = [], tools, code }] of replies.entries()) {
    if (documents.length === 0) {
      continue;
    }
    const next = replies[at + 1]?.id ?? Number.POSITIVE_INFINITY;
    const own = results.filter((result) => result.id > id && result.id < next);
    const called = [...tools, ...code, ...documents].map(
      ({ callId }) => callId
    );
    for (const document of documents) {
      const [result, ...others] = own.filter(
        ({ callId }) => callId === document.callId
      );
      if (
        result?.failed === false &&
        others.length === 0 &&
        called.filter((each) => each === document.callId).length === 1
      ) {
        latest.set(document.title, document);
      }
    }
  }
  return [...latest.values()];
};

/** The document, as a card. `found`: the pages its answer's web searches found, which it may cite. */
export const DocumentCard = ({
  document: { title, markdown },
  found,
}: {
  document: ChatDocumentWritten;
  found: FoundPages;
}) => {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const { text, words, citations } = citedAnswer(
    withoutTitleLine(markdown, title),
    found,
    false
  );
  const save = async (format: ExportFormat): Promise<void> => {
    try {
      await exportAs(
        {
          name: fileNameOf(title, "grasp-document"),
          title,
          markdown: () => withAddresses(markdown, found.ids),
        },
        format,
        i18n.locale
      );
    } catch {
      toast.error(t`This couldn't be exported. Try again.`);
    }
  };
  return (
    <ChatCard label={t`Document: ${title}`} region>
      <button
        aria-label={t`Open the document: ${title}`}
        onClick={() => {
          setOpen(true);
        }}
        type="button"
        {...planButton}
      >
        <OpeningPreview
          icon={FileIcon}
          label={t({
            message: "Document",
            context: "what Grasp wrote for the person to keep",
          })}
          preview={linesOf(words)}
          title={title}
        />
      </button>
      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent style={styles.page}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <Citations value={citations}>
              <AnswerLinks>
                <Markdown headingLevel={3} live="off">
                  {text}
                </Markdown>
              </AnswerLinks>
            </Citations>
          </DialogBody>
          <DialogFooter>
            <Button
              onClick={async () => {
                await save("md");
              }}
              size="sm"
              variant="outline"
            >
              <Icon icon={FileDocIcon} />
              <Trans>Download as Markdown</Trans>
            </Button>
            <Button
              onClick={async () => {
                await save("pdf");
              }}
              size="sm"
            >
              <Icon icon={FilePdfIcon} />
              <Trans>Download as PDF</Trans>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </ChatCard>
  );
};
