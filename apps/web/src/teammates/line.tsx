import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import * as stylex from "@stylexjs/stylex";

import { styles } from "./styles.ts";

export const Line = ({ name }: { name: string }) => (
  <div {...stylex.props(styles.line)}>
    <span {...stylex.props(styles.rule)} />
    <Avatar name={name} size="sm">
      <AvatarFallback />
    </Avatar>
    <span {...stylex.props(styles.rule)} />
  </div>
);
