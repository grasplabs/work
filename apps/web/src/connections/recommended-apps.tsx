import type { Identity } from "@grasp-os/shared/rpc";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { FileDocIcon, Icon, UsersIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { formatList } from "../format.ts";
import { BareLogo } from "./bare-logo.tsx";
import { brands, isBrand } from "./brands.ts";
import {
  ConnectorRow,
  ConnectorRows,
  ConnectorSection,
} from "./connector-row.tsx";
import type { Reason, Recommendation } from "./recommended.ts";
import { logoOf } from "./saved-logos.ts";

// Recommended, the overview's first run of rows (Ruben's direction B,
// RUB-68): each app with the one reason it is there in place of what it is
// for, a mark before it (the suite's own, a document, people), and one
// line under the heading saying where the reasons come from.

const styles = stylex.create({
  why: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
  },
  icon: { display: "inline-flex", flexShrink: 0 },
  words: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
});

/** A reason, as the tile says it; `name`, the app's, names the suite. */
const Why = ({ reason, name }: { reason: Reason; name: string }) => {
  const { t } = useLingui();
  let mark = <Icon icon={FileDocIcon} />;
  let words: string;
  if (reason.kind === "suite") {
    // A suite override takes precedence over its drawn mark.
    const brand = isBrand(reason.suite) ? brands[reason.suite] : undefined;
    mark = (
      <BrandIcon
        decorative
        {...(brand === undefined ? {} : { logo: brand.logo })}
        name={brand?.name ?? name}
        size="xs"
        tile={false}
      />
    );
    const logo = logoOf(reason.suite, null);
    if (logo !== null) {
      mark = <BareLogo fallback={mark} src={logo} />;
    }
    words = t`You work in ${name}`;
  } else if (reason.kind === "documents") {
    const teams = formatList(reason.teams);
    words =
      reason.teams.length === 0
        ? t`In the company's documents`
        : t`In ${teams} documents`;
  } else {
    mark = <Icon icon={UsersIcon} />;
    const { people } = reason;
    words = t`${plural(people, { one: "Asked for by # person", other: "Asked for by # people" })}`;
  }
  return (
    <span {...stylex.props(styles.why)}>
      <span aria-hidden="true" {...stylex.props(styles.icon)}>
        {mark}
      </span>
      <span {...stylex.props(styles.words)}>{words}</span>
    </span>
  );
};

/**
 * Where Grasp looks for its reasons, as one sentence: the suite the
 * kickoff names, when it names one Grasp recommends, then the documents
 * and the requests.
 */
const useSources = (recommended: readonly Recommendation[]): string => {
  const { t } = useLingui();
  const suite = recommended.find(({ reason }) => reason.kind === "suite")
    ?.integration.name;
  return suite === undefined
    ? t`From your documents and what people asked for.`
    : t`From your ${suite}, your documents and what people asked for.`;
};

/**
 * The apps to connect first, each saying why, two to a line as every kind's
 * are; nothing when there are none. A hairline under them where the
 * catalog follows (`divided`).
 */
export const RecommendedApps = ({
  recommended,
  identity,
  divided = false,
}: {
  recommended: readonly Recommendation[];
  identity: Identity;
  divided?: boolean;
}) => {
  const { t } = useLingui();
  const sources = useSources(recommended);
  if (recommended.length === 0) {
    return null;
  }
  const title = t({ message: "Recommended", context: "apps to connect first" });
  return (
    <ConnectorSection description={sources} divided={divided} title={title}>
      <ConnectorRows
        label={title}
        rows={recommended.map(({ integration, reason }) => ({
          key: integration.key,
          name: integration.name,
          row: (
            <ConnectorRow
              fact={<Why name={integration.name} reason={reason} />}
              identity={identity}
              integration={integration}
            />
          ),
        }))}
      />
    </ConnectorSection>
  );
};
