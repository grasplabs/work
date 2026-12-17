import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@grasp-os/ui/components/code-block";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { ScrollArea } from "@grasp-os/ui/components/scroll-area";
import { LogOutIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { appUnreadable } from "../error-words.ts";
import { PageFailed, shownFailure } from "../frame/page-states.tsx";
import type { FailureReason, PageState } from "./page-host.ts";
import { PreviewFailed } from "./preview-failed.tsx";

// What an App's frame shows in place of its page once the page failed
// or its person signed out (page-frame.tsx): the frame's failed page where
// the page would be (frame/page-states.tsx, as #2503's frame/page-failed.tsx),
// what happened as its heading, one plain sentence why and Try again. A
// preview says the same on a card in its canvas (preview-failed.tsx), with
// Fix with Grasp, which asks the App's chat, where its draft broke it.
// A version published before a Grasp update is published again from the
// workspace's own Publish (drafts/share-with-team.tsx).
// What core or the browser said is there too, folded away, for whoever
// wants it. No line on whether Grasp can be reached: every frame keeps a
// connection of its own, which the tab's does not speak for.

const styles = stylex.create({
  // The fold runs the width of the words above it, its trigger in their
  // middle, as they are.
  fold: { width: "100%" },
  foldTrigger: { justifySelf: "center" },
  // On a preview's card a long stack trace scrolls under its copy button,
  // so the card stays a card.
  trace: { maxHeight: "12rem" },
  // Signed out: the message in the canvas's middle.
  place: {
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: space[6],
  },
});

const titles: Readonly<Record<FailureReason, MessageDescriptor>> = {
  forbidden: msg`You can't open this App`,
  unreadable: msg`You can't open this App`,
  "not-found": msg`This page doesn't exist`,
  "not-running": msg`Nothing to run yet`,
  broken: msg`This page couldn't load`,
  "timed-out": msg`This page didn't start`,
  left: msg`This page was stopped`,
  disconnected: msg`This page lost its connection`,
  unreviewed: msg`This page couldn't be checked`,
  revoked: msg`This version was turned off`,
  blocked: msg`This page was stopped`,
  "principal-changed": msg`Someone else signed in`,
  corrupt: msg`This page couldn't load`,
  "not-sealed": msg`This version can't open`,
  "version-revoked": msg`This version was turned off`,
  outdated: msg`This version can't open`,
  unsupported: msg`This browser is too old`,
  "no-cookie": msg`Apps can't open in this browser`,
  "no-address": msg`Apps aren't set up yet`,
  unknown: msg`This page couldn't load`,
};

const reasons: Readonly<Record<FailureReason, MessageDescriptor>> = {
  unreadable: appUnreadable,
  forbidden: msg`You can't open this App: your role doesn't allow it, or it uses data you aren't allowed to see.`,
  "not-found": msg`This page doesn't exist in the App.`,
  "not-running": msg`This App hasn't been published yet.`,
  broken: msg`This page has errors. Ask someone who builds the App to fix them.`,
  "timed-out": msg`It took too long to open, maybe because your connection is slow. Try again.`,
  left: msg`This page tried to do something it isn't allowed to, so it was stopped. Try again to open it.`,
  disconnected: msg`This page lost its connection to Grasp and was stopped.`,
  unreviewed: msg`Grasp couldn't check this page. Try again.`,
  revoked: msg`This version of the App was turned off, so the page was stopped. Someone who builds it can publish another version from History.`,
  blocked: msg`A code package this App uses was found to be harmful and is now blocked. Ask Grasp in the chat to replace it.`,
  "principal-changed": msg`Someone else signed in on this browser, so this page was stopped. Try again to open it as the person signed in now.`,
  corrupt: msg`This version of the App is damaged and can't be opened. Contact Grasp support.`,
  "not-sealed": msg`This version of the App can't be opened. Someone who builds the App can publish it again.`,
  "version-revoked": msg`This version of the App was turned off. Someone who builds it can publish another version from History.`,
  outdated: msg`This App has to be published again after a Grasp update. Someone who builds it can do that.`,
  unsupported: msg`This browser is too old for App pages. Update it, or open this page in a current Chrome, Edge, Firefox or Safari.`,
  // The browser kept no cookie of the App's address: Safari before 26.2,
  // which keeps none for a frame on another site, or any browser set to
  // block them. The frame can't tell which, so neither is named.
  "no-cookie": msg`This browser is blocking what Apps need to open. Update it, or allow cookies for Grasp's Apps.`,
  "no-address": msg`Apps can't open yet because their address isn't set up. Ask whoever set up Grasp for your company.`,
  unknown: msg`Something went wrong.`,
};

/** What trying again can't help, until someone sets something up. */
const noRetry: ReadonlySet<FailureReason> = new Set(["no-address"]);

/** What a preview's draft broke, rather than the browser or someone's access. */
const draftFailures: ReadonlySet<FailureReason> = new Set([
  "broken",
  "timed-out",
  "not-found",
  "disconnected",
  "unknown",
]);

/** Whether the draft in a preview caused `reason`: Grasp can fix it. */
const fromTheDraft = (reason: FailureReason): boolean =>
  draftFailures.has(reason);

/** Failures of a preview said as the preview's rather than a page's. */
const previewStarts: ReadonlySet<FailureReason> = new Set([
  "broken",
  "timed-out",
  "unknown",
]);

/**
 * What core or the browser said of a failure, to read and copy: whole in
 * a page's room, or at most a few lines tall and scrolling (`scrolls`).
 */
const FailureDetails = ({
  details,
  scrolls = false,
}: {
  details: string;
  scrolls?: boolean;
}) => {
  const { t } = useLingui();
  return (
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle />
        <CodeBlockActions>
          <CodeBlockCopyButton value={details} />
        </CodeBlockActions>
      </CodeBlockHeader>
      {scrolls ? (
        <ScrollArea aria-label={t`Technical details`} style={styles.trace}>
          <CodeBlockContent maxLines={false} wrap>
            {details}
          </CodeBlockContent>
        </ScrollArea>
      ) : (
        <CodeBlockContent wrap>{details}</CodeBlockContent>
      )}
    </CodeBlock>
  );
};

/**
 * The frame's failed or signed-out `state` (`preview` when it shows a
 * draft), with Try again (`onRetry`) unless trying again can't help
 * (`noRetry`), and on a preview Fix with Grasp (`onFix`) when given and
 * the draft caused it.
 */
export const FrameFailure = ({
  state,
  preview,
  onRetry,
  onFix,
}: {
  state: Extract<PageState, { status: "failed" | "signed-out" }>;
  preview: boolean;
  onRetry: () => void;
  onFix?: (() => void) | undefined;
}) => {
  const { i18n, t } = useLingui();
  if (state.status === "signed-out") {
    return (
      <div {...stylex.props(styles.place)}>
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={LogOutIcon} />
            <EmptyTitle level={2}>
              <Trans>Your session has ended</Trans>
            </EmptyTitle>
            <EmptyDescription>
              <Trans>Sign in again to go on.</Trans>
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      </div>
    );
  }
  const { reason, detail } = state;
  const retry = noRetry.has(reason) ? undefined : onRetry;
  const details = detail === undefined ? reason : `${reason}\n${detail}`;
  if (preview) {
    return (
      <PreviewFailed
        onFix={fromTheDraft(reason) ? onFix : undefined}
        onRetry={retry}
        sentence={
          reason === "broken"
            ? t`The draft has errors. Ask Grasp in the chat to fix them.`
            : shownFailure(i18n._(reasons[reason])).sentence
        }
        title={
          previewStarts.has(reason)
            ? t`The preview didn't start`
            : i18n._(titles[reason])
        }
      >
        <FailureDetails details={details} scrolls />
      </PreviewFailed>
    );
  }
  return (
    <PageFailed
      heading="h2"
      onRetry={retry}
      reason={i18n._(reasons[reason])}
      title={i18n._(titles[reason])}
    >
      <div {...stylex.props(styles.fold)}>
        <Collapsible fitContent>
          <CollapsibleTrigger style={styles.foldTrigger}>
            {t`Technical details`}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <FailureDetails details={details} />
          </CollapsibleContent>
        </Collapsible>
      </div>
    </PageFailed>
  );
};
