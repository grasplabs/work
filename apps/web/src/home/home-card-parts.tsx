import {
  Alert,
  AlertAction,
  AlertDescription,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import type { Directory } from "../directory.ts";
import { arrival } from "./collapsible-section.tsx";
import { HomeActionBody } from "./home-action-body.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { CardAct } from "./home-card.tsx";
import { HomeDecisionBody } from "./home-decision-body.tsx";
import type { HomeItem } from "./home-items.ts";
import { HomeAge } from "./home-list.tsx";
import { HomeNoticeBody } from "./home-notice-body.tsx";
import { HomeSourceName } from "./home-source-badge.tsx";

// The parts of a card on Home under its title: the line beneath it, its
// body by its kind, and why core refused what was asked, with Retry.

/**
 * The line under a card's title: while it waits, where it comes from and
 * when it came in; once it left, `result`, what became of it.
 */
export const CardMeta = ({
  item,
  result,
  resultId,
}: {
  item: HomeItem;
  result: string | undefined;
  resultId: string;
}) => {
  const { t } = useLingui();
  if (result !== undefined) {
    return (
      <span id={resultId} {...stylex.props(arrival.fade)}>
        <Text as="span" color="muted" size="xs">
          {result}
        </Text>
      </span>
    );
  }
  return (
    <span {...stylex.props(cardStyles.meta)}>
      <Text as="span" color="muted" size="xs">
        <HomeSourceName source={item.source} /> · <HomeAge at={item.at} />
      </Text>
      {item.urgent ? (
        <Badge size="sm" variant="warning">
          {t({
            message: "Blocks work",
            context: "inbox: something waits on this item",
          })}
        </Badge>
      ) : null}
    </span>
  );
};

/** A card's body, by its kind. */
export const CardBody = ({
  act,
  item,
  directory,
}: {
  act: CardAct;
  item: HomeItem;
  directory: Directory;
}) => (
  <div {...stylex.props(cardStyles.body)}>
    {item.body === "action" ? (
      <HomeActionBody act={act} directory={directory} item={item} />
    ) : null}
    {item.body === "decision" ? (
      <HomeDecisionBody act={act} item={item} />
    ) : null}
    {item.body === "notice" ? <HomeNoticeBody act={act} item={item} /> : null}
  </div>
);

/** Why core refused what was asked of the card, with Retry. */
export const CardFailure = ({
  reason,
  busy,
  onRetry,
}: {
  reason: string;
  busy: boolean;
  onRetry: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(cardStyles.body)}>
      <Alert live="assertive" variant="destructive">
        <AlertDescription>{reason}</AlertDescription>
        {onRetry === undefined ? null : (
          <AlertAction>
            <Button
              disabled={busy}
              onClick={() => {
                onRetry();
              }}
              size="sm"
              variant="outline"
            >
              {t`Retry`}
            </Button>
          </AlertAction>
        )}
      </Alert>
    </div>
  );
};
