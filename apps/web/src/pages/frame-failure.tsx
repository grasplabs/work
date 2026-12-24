import { Button } from "@grasp-os/ui/components/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@grasp-os/ui/components/code-block";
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
import { Link } from "@tanstack/react-router";

import { appUnreadable } from "../error-words.ts";
import { shownFailure } from "../frame/page-states.tsx";
import { FixButton } from "./fix-button.tsx";
import type { OfferedFix } from "./fix-button.tsx";
import type { FailureReason, PageState } from "./page-host.ts";
import { PreviewFailed } from "./preview-failed.tsx";

// What an App's frame shows in place of its page once the page failed
// or its person signed out (page-frame.tsx): a card where the page would be
// (preview-failed.tsx), what happened as its heading and one plain sentence
// why. Who builds the App gets Fix with Grasp, which asks its chat, Try
// again, and what core or the browser said, folded away; anyone else only
// Try again, and never why the App's own code failed.
// A version published before a Grasp update is published again from the
// workspace's own Publish (drafts/share-with-team.tsx). No line on whether Grasp can be reached: every frame keeps a
// connection of its own, which the tab's does not speak for.

const styles = stylex.create({
  // A long stack trace scrolls under its copy button,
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

/**
 * What no change of the App helps with: the person's browser, session or
 * access, or Grasp itself.
 */
const noFix: ReadonlySet<FailureReason> = new Set([
  "forbidden",
  "unreadable",
  "principal-changed",
  "unsupported",
  "no-cookie",
  "no-address",
  "unreviewed",
  "corrupt",
  "not-running",
  "disconnected",
]);

/** Whether Grasp can fix an App whose frame failed with `reason`. */
export const fixable = (reason: FailureReason): boolean => !noFix.has(reason);

/** Core's refusals of the person, which say nothing more to whom it refused. */
const accessRefusals: ReadonlySet<FailureReason> = new Set([
  "forbidden",
  "unreadable",
  "not-found",
  "principal-changed",
]);

/** The App's own failures, whose causes only who builds it hears. */
const pageFailures: ReadonlySet<FailureReason> = new Set(["broken", "unknown"]);

/** Failures of a preview said as the preview's rather than a page's. */
const previewStarts: ReadonlySet<FailureReason> = new Set([
  "broken",
  "timed-out",
  "unknown",
]);

/**
 * What core or the browser said of a failure, to read and copy: at most a
 * few lines tall, and scrolling.
 */
const FailureDetails = ({ details }: { details: string }) => {
  const { t } = useLingui();
  return (
    <CodeBlock>
      <CodeBlockHeader>
        <CodeBlockTitle />
        <CodeBlockActions>
          <CodeBlockCopyButton value={details} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <ScrollArea aria-label={t`Technical details`} style={styles.trace}>
        <CodeBlockContent maxLines={false} wrap>
          {details}
        </CodeBlockContent>
      </ScrollArea>
    </CodeBlock>
  );
};

/**
 * The frame's failed or signed-out `state` (`preview` when it shows a
 * draft). Who builds the App, as core confirmed it (`builds`), hears why,
 * with Fix with Grasp first where Grasp can help (`fixable`) and the page
 * offers it (`fix`), Try again unless that can't (`noRetry`), and the
 * technical details, unless what failed is their access
 * (`accessRefusals`). Anyone else hears that it doesn't load, and may try
 * again: a preview's address alone makes nobody its builder. Whom core says
 * there is no such App gets a way back to theirs: it says the same of one
 * that isn't shared with them, so the page names both and tells neither.
 */
export const FrameFailure = ({
  state,
  preview,
  builds,
  onRetry,
  fix,
}: {
  state: Extract<PageState, { status: "failed" | "signed-out" }>;
  preview: boolean;
  builds: boolean;
  onRetry: () => void;
  fix?: OfferedFix | undefined;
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
  if (!builds && reason === "not-found") {
    return (
      <PreviewFailed
        actions={
          <Button asChild>
            <Link to="/apps">{t`Back to Apps`}</Link>
          </Button>
        }
        sentence={t`This app may not be shared with you, or it may not exist.`}
        title={t`You can't open this page`}
      />
    );
  }
  const offered = fixable(reason) ? fix : undefined;
  const said = (): { title: string; sentence: string | undefined } => {
    if (!builds && pageFailures.has(reason)) {
      return {
        title: t`This app couldn't load right now`,
        sentence: t`Someone who builds it can check its settings.`,
      };
    }
    const title =
      preview && previewStarts.has(reason)
        ? t`The preview didn't start`
        : i18n._(titles[reason]);
    if (builds && reason === "broken") {
      return {
        title,
        sentence: preview
          ? t`The draft has errors. Ask Grasp in the chat to fix them.`
          : t`This page has errors. Grasp can find out why and fix them.`,
      };
    }
    return { title, sentence: shownFailure(i18n._(reasons[reason])).sentence };
  };
  const { title, sentence } = said();
  const retries = !noRetry.has(reason);
  return (
    <PreviewFailed
      actions={
        offered === undefined && !retries ? undefined : (
          <>
            {offered === undefined ? null : <FixButton fix={offered} />}
            {retries ? (
              <Button
                onClick={onRetry}
                variant={offered === undefined ? "default" : "outline"}
              >
                {t`Try again`}
              </Button>
            ) : null}
          </>
        )
      }
      sentence={sentence}
      title={title}
    >
      {builds && !accessRefusals.has(reason) ? (
        <FailureDetails
          details={detail === undefined ? reason : `${reason}\n${detail}`}
        />
      ) : undefined}
    </PreviewFailed>
  );
};
