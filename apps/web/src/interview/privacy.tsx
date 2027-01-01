import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import { Icon, LockIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { windowTitle } from "../onboarding/room-windows.ts";

// What becomes of their answers, in the header while they decide whether to
// talk, and only then: a press opens the promises they agree to
// (`participationNotice`).

const styles = stylex.create({
  list: { display: "grid", gap: space["3"], margin: 0 },
  lead: { fontWeight: font.weightMedium, color: colors.foreground },
  text: { margin: 0, color: colors.mutedForeground, textWrap: "pretty" },
});

export const Privacy = () => {
  const { t } = useLingui();
  const promises: { lead: string; text: string }[] = [
    {
      lead: t`How you work`,
      text: t`What you say about your work is only shared at team level, never traceable to you.`,
    },
    {
      lead: t`Opinions and feedback`,
      text: t`Stay fully anonymous and only show once 5 or more colleagues say the same, never with your name or team.`,
    },
    {
      lead: t`No audio kept`,
      text: t`Your voice isn’t saved, only the text.`,
    },
    {
      lead: t`You’re in control`,
      text: t`Nothing is shared until you’ve reviewed and approved it.`,
    },
    {
      lead: t`Change it later`,
      text: t`You can change or delete everything up to 7 days after the conversation.`,
    },
    {
      lead: t`How the interview did`,
      text: t`An automated check rates how the interviewer did its job, for example whether it covered your work or went in circles, in fixed categories. Grasp sees those ratings only for your company as a whole, never what anyone said.`,
    },
  ];
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost">
          <Icon icon={LockIcon} />
          {t`Your privacy`}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            <span
              {...stylex.props(windowTitle.serif)}
            >{t`What happens to your answers`}</span>
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <dl {...stylex.props(styles.list)}>
            {promises.map(({ lead, text }) => (
              <div key={lead}>
                <dt {...stylex.props(styles.lead)}>{lead}</dt>
                <dd {...stylex.props(styles.text)}>{text}</dd>
              </div>
            ))}
          </dl>
        </DialogBody>
        <DialogFooter>
          <DialogClose variant="default">{t`Got it`}</DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
