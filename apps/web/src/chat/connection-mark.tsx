import { CableIcon, Icon } from "@grasp-os/ui/lib/icons";
import { size } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { BareLogo } from "../connections/bare-logo.tsx";
import { brands, isBrand } from "../connections/brands.ts";
import { logoOf } from "../connections/saved-logos.ts";
import type { SourceName } from "./thread/sources.tsx";

const styles = stylex.create({
  mark: {
    [iconVars.size]: size.iconSm,
    width: size.iconSm,
    height: size.iconSm,
    flexShrink: 0,
    display: "inline-flex",
  },
});

/** Only a connection the person can see supplies a provider and logo. */
export const ConnectionMark = ({
  source,
}: {
  source: SourceName | undefined;
}) => {
  const logo = source && logoOf(source.provider, source.logo);
  const icon =
    source && isBrand(source.provider)
      ? brands[source.provider].logo
      : CableIcon;
  const fallback = <Icon icon={icon} />;
  return (
    <span aria-hidden="true" {...stylex.props(styles.mark)}>
      {logo !== null && logo !== undefined ? (
        <BareLogo fallback={fallback} src={logo} />
      ) : (
        fallback
      )}
    </span>
  );
};
