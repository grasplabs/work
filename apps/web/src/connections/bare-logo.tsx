import { size } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactElement } from "react";

import { logoGround } from "./logo-ground.ts";

const styles = stylex.create({
  logo: {
    flexShrink: 0,
    width: size.iconSm,
    height: size.iconSm,
    objectFit: "contain",
  },
});

/**
 * A connector's logo (`logoOf`) without a tile, 16px beside words that name
 * it, so decorative: `fallback` in its place where it doesn't load.
 */
export const BareLogo = ({
  src,
  fallback,
}: {
  src: string;
  fallback: ReactElement | null;
}) => {
  const [missing, setMissing] = useState<string>();
  return src === missing ? (
    fallback
  ) : (
    <img
      alt=""
      aria-hidden="true"
      decoding="async"
      loading="lazy"
      onError={() => {
        setMissing(src);
      }}
      src={src}
      {...stylex.props(styles.logo, logoGround.bare)}
    />
  );
};
