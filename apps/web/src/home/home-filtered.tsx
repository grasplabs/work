import type {
  FilteredMail,
  HomePreferencesView,
} from "@grasp-os/shared/home-preferences";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@grasp-os/ui/components/dialog";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, ArrowUpRightIcon, CheckIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { formatDayMonth } from "../format.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";

const styles = stylex.create({
  popup: {
    width: {
      default: `min(38rem, 100% - 2 * ${space["6"]})`,
      [media.maxSm]: "100%",
    },
  },
  list: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    paddingBlockEnd: space["6"],
  },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["1"],
    backgroundColor: colors.muted,
    borderColor: colors.border,
    borderStyle: "solid",
    borderWidth: 1,
    borderRadius: radius.lg,
    marginInline: { default: 0, [media.maxSm]: `calc(-1 * ${space["2"]})` },
    padding: { default: space["4"], [media.maxSm]: space["3"] },
    overflowWrap: "anywhere",
    minWidth: 0,
  },
  line: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: space["3"],
  },
  date: { flexShrink: 0 },
  original: { marginInlineStart: "auto" },
  alert: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.destructive,
  },
  footer: {
    display: "flex",
    gap: { default: space["1"], [media.maxSm]: 0 },
    flexWrap: "wrap",
    alignItems: "center",
    marginBlockStart: space["2"],
  },
});

interface Read {
  mail: FilteredMail[];
  choices: HomePreferencesView;
}

export const FilteredDialog = ({
  open,
  onClose,
  onChange,
}: {
  open: boolean;
  onClose: () => void;
  onChange: () => void;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const [read, setRead] = useState<Read | "failed">();
  const [actionId, setActionId] = useState<string>();
  const [notice, setNotice] = useState("");
  const { busy, run, failure, clear } = useCoreAction();
  const list = useRef<HTMLDivElement>(null);
  const next = useRef<number | null>(null);
  useEffect(() => {
    if (!open || read !== undefined) {
      return nothing;
    }
    let current = true;
    const load = async () => {
      const answer = await loadFromCore(core, async (session) => ({
        mail: await session.home.filtered(),
        choices: await session.home.preferences(),
      }));
      if (current) {
        setRead(answer.state === "ready" ? answer.data : "failed");
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [core, open, read]);
  useLayoutEffect(() => {
    if (read === undefined || next.current === null || busy || !list.current) {
      return;
    }
    const buttons =
      list.current.querySelectorAll<HTMLButtonElement>("[data-restore]");
    (
      buttons[Math.min(next.current, buttons.length - 1)] ?? list.current
    ).focus();
    next.current = null;
  }, [read, busy]);
  const restore = async (item: FilteredMail, index: number) => {
    if (read === undefined || read === "failed") {
      return;
    }
    setActionId(item.id);
    const ok = await run(async (session) => {
      await session.home.restoreFiltered(item.id);
      return true;
    });
    if (ok === undefined) {
      return;
    }
    next.current = index;
    setRead({
      ...read,
      mail: read.mail.filter((other) => other.id !== item.id),
    });
    const { subject } = item;
    setNotice(t`${subject} is back on Home.`);
    onChange();
  };
  const toggle = async ({ sender, id }: FilteredMail, active: boolean) => {
    if (read === undefined || read === "failed") {
      return;
    }
    setActionId(id);
    const { preferences, version } = read.choices;
    const focusRules = active
      ? preferences.focusRules.filter((rule) => rule.toLowerCase() !== sender)
      : [...preferences.focusRules, sender];
    const saved = await run(
      async (session) =>
        await session.home.setPreferences(
          { ...preferences, focusRules },
          version
        )
    );
    if (saved) {
      setRead({ ...read, choices: saved });
      onChange();
    }
  };
  const original = async (id: string) => {
    setActionId(id);
    const url = await run(
      async (session) => await session.home.openFiltered(id)
    );
    if (url !== undefined) {
      const link = document.createElement("a");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.click();
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(shown) => {
        if (!shown && !busy) {
          onClose();
          setRead(undefined);
          setNotice("");
          clear();
        }
      }}
    >
      <DialogContent style={styles.popup}>
        <DialogHeader>
          <DialogTitle>{t`Filtered by Grasp`}</DialogTitle>
          <DialogDescription>{t`Messages from the last 14 days. Your mailbox stays unchanged.`}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div
            ref={list}
            tabIndex={-1}
            aria-busy={busy || read === undefined}
            {...stylex.props(styles.list)}
          >
            {read === undefined && <Text>{t`Loading…`}</Text>}
            {read === "failed" && (
              <p role="alert" {...stylex.props(styles.alert)}>
                {t`Couldn’t load filtered mail. Close this window and try again.`}
              </p>
            )}
            {read !== undefined &&
              read !== "failed" &&
              read.mail.length === 0 && (
                <Text>{t`No messages were filtered.`}</Text>
              )}
            {read !== undefined &&
              read !== "failed" &&
              read.mail.map((item, index) => {
                const { sender, subject, id, at } = item;
                const active = read.choices.preferences.focusRules.some(
                  (rule) => rule.toLowerCase() === sender
                );
                return (
                  <article
                    aria-label={subject}
                    key={id}
                    {...stylex.props(styles.row)}
                  >
                    <div {...stylex.props(styles.line)}>
                      <Text size="sm" weight="medium" color="default">
                        <bdi>{sender}</bdi>
                      </Text>
                      <Text size="sm" color="muted" style={styles.date}>
                        <time dateTime={at}>{formatDayMonth(at)}</time>
                      </Text>
                    </div>
                    <Text size="sm" color="default">
                      <bdi>{subject}</bdi>
                    </Text>
                    <Text
                      color="muted"
                      size="sm"
                    >{t`Looks routine, with no action needed.`}</Text>
                    <div {...stylex.props(styles.footer)}>
                      <Button
                        data-restore=""
                        disabled={busy}
                        focusableWhenDisabled
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          void restore(item, index);
                        }}
                      >{t`Move to Home`}</Button>
                      <Button
                        aria-pressed={active}
                        disabled={busy}
                        focusableWhenDisabled
                        size="xs"
                        variant="ghost"
                        onClick={() => {
                          void toggle(item, active);
                        }}
                      >
                        {active && <Icon icon={CheckIcon} />}
                        {t`Never filter this sender`}
                      </Button>
                      <Button
                        aria-label={t`Open original`}
                        style={styles.original}
                        disabled={busy}
                        focusableWhenDisabled
                        size="icon-xs"
                        variant="ghost"
                        onClick={() => {
                          void original(id);
                        }}
                      >
                        <Icon icon={ArrowUpRightIcon} />
                      </Button>
                    </div>
                    {actionId === id && failure !== undefined && (
                      <p role="alert" {...stylex.props(styles.alert)}>
                        {failure}
                      </p>
                    )}
                  </article>
                );
              })}
          </div>
          <output aria-live="polite" {...stylex.props(visuallyHidden)}>
            {notice}
          </output>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
};
