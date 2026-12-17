import { validTeammateHandle } from "@grasp-os/shared/inbound-mail";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardAction,
  CardContent,
} from "@grasp-os/ui/components/card";
import {
  Dialog,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogFooter,
  DialogClose,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldLabel,
  FieldDescription,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { CalmPage, CalmSkeleton } from "../frame/calm-page.tsx";
import { pageText } from "../frame/page-text.ts";
import { useTeammates } from "./use-teammates.ts";
import type { Teammates } from "./use-teammates.ts";

const styles = stylex.create({
  stack: { display: "grid", gap: space["5"], minWidth: 0 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    flexWrap: "wrap",
  },
  message: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
});
const EmailSetup = ({ team }: { team: Teammates }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const [handle, setHandle] = useState("nova");
  const [display, setDisplay] = useState("Nova");
  const save = async () => {
    if (await team.act({ type: "setup", handle, display })) {
      setOpen(false);
    }
  };
  return (
    <>
      <Button
        onClick={() => {
          setOpen(true);
        }}
      >{t`Set up email`}</Button>
      <Dialog open={open} onOpenChange={setOpen} dismissible={!team.busy}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t`Set up email`}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div {...stylex.props(styles.stack)}>
              <Field>
                <FieldLabel>{t`Handle`}</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    value={handle}
                    onValueChange={setHandle}
                    disabled={team.busy}
                  />
                  <InputGroupAddon align="inline-end">
                    {team.page?.suffix}
                  </InputGroupAddon>
                </InputGroup>
                <FieldDescription>{t`You can't change this address later. Only your team can give it instructions.`}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel>{t`Send as`}</FieldLabel>
                <Input
                  maxLength={100}
                  value={display}
                  onValueChange={setDisplay}
                  disabled={team.busy}
                />
              </Field>
              {team.failed && (
                <Text>{t`Check the address and try again.`}</Text>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <DialogClose>{t`Cancel`}</DialogClose>
            <Button
              disabled={
                team.busy ||
                !validTeammateHandle(handle) ||
                display.trim().length > 100 ||
                display.trim() === ""
              }
              onClick={() => {
                void save();
              }}
            >{t`Create address`}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

const Activity = ({ team }: { team: Teammates }) => {
  const { t } = useLingui();
  const [blocked, setBlocked] = useState(false);
  const send = async () => {
    setBlocked(await team.act({ type: "simulate", kind: "hostile" }));
  };
  const status = {
    drafting: t`Drafting…`,
    dismissed: t`Dismissed`,
    failed: t`Couldn’t send. Review before retrying.`,
    pending: t`Waiting for approval`,
    approved: t`Sending…`,
    sent: t`Sent`,
    skipped: t`Skipped`,
    unknown_outcome: t`Delivery uncertain. Check before sending again.`,
  };
  const { page } = team;
  if (!page) {
    return null;
  }
  return (
    <div {...stylex.props(styles.stack)}>
      {import.meta.env.DEV && page.local && page.status === "active" && (
        <div {...stylex.props(styles.row)}>
          <Button
            disabled={team.busy}
            variant="outline"
            onClick={() => {
              setBlocked(false);
              void team.act({ type: "simulate", kind: "reply" });
            }}
          >{t`Femke replies`}</Button>
          <Button
            disabled={team.busy}
            variant="outline"
            onClick={() => {
              void send();
            }}
          >{t`Hostile outside email`}</Button>
          {blocked && <Text>{t`Blocked before any action.`}</Text>}
        </div>
      )}
      <Text weight="medium">{t`Activity`}</Text>
      {page.items.map((item) => (
        <div key={item.id} {...stylex.props(styles.row)}>
          <Text>{item.contact}</Text>
          <Text size="sm">{status[item.status]}</Text>
          {item.status === "unknown_outcome" && (
            <Button
              variant="outline"
              disabled={team.busy}
              onClick={() => {
                void team.act({
                  type: "dismiss",
                  id: item.id,
                  digest: item.digest,
                });
              }}
            >{t`Dismiss`}</Button>
          )}
          {item.status === "failed" && (
            <Button
              variant="outline"
              disabled={team.busy}
              onClick={() => {
                void team.act({
                  type: "retry",
                  id: item.id,
                  digest: item.digest,
                });
              }}
            >{t`Try again`}</Button>
          )}
          {item.status === "pending" && (
            <Button variant="link" asChild>
              <Link to="/inbox">{t`Review on Home`}</Link>
            </Button>
          )}
        </div>
      ))}
      {import.meta.env.DEV && page.local && (
        <Card variant="outline">
          <CardHeader>
            <CardTitle>{t`Local outbox`}</CardTitle>
            <CardDescription>{t`Captured locally. No email leaves this computer.`}</CardDescription>
          </CardHeader>
          <CardContent>
            <div {...stylex.props(styles.stack)}>
              {!page.items.some((item) => item.status === "sent") && (
                <Text color="muted">{t`No messages sent yet.`}</Text>
              )}
              {page.items
                .filter((item) => item.status === "sent")
                .map((item) => (
                  <div key={item.id} {...stylex.props(styles.message)}>
                    <Text weight="medium">{item.contact}</Text>
                    <Text>{item.body}</Text>
                  </div>
                ))}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
};

const Controls = ({ team, admin }: { team: Teammates; admin: boolean }) => {
  const { t } = useLingui();
  const [email, setEmail] = useState("");
  const { page, busy, act } = team;
  if (!page?.status) {
    return null;
  }
  const { generation, status } = page;
  const labels = { paused: t`Paused`, active: t`Active`, revoked: t`Revoked` };
  return (
    <div {...stylex.props(styles.row)}>
      <Text>{labels[status]}</Text>
      {status === "active" && (admin || page.sponsor) && (
        <Button
          disabled={busy}
          variant="outline"
          onClick={() => {
            void act({ type: "pause", generation });
          }}
        >{t`Pause`}</Button>
      )}
      {status === "paused" && admin && (
        <Button
          disabled={busy}
          onClick={() => {
            void act({ type: "resume", generation });
          }}
        >{t`Resume`}</Button>
      )}
      {admin && status !== "revoked" && (
        <>
          <Input
            type="email"
            aria-label={t`New sponsor’s email`}
            placeholder={t`New sponsor’s email`}
            value={email}
            onValueChange={setEmail}
          />
          <Button
            disabled={busy || !email.trim()}
            variant="outline"
            onClick={async () => {
              if (
                await act({
                  type: "reassignSponsor",
                  email: email.trim(),
                  generation,
                })
              ) {
                setEmail("");
              }
            }}
          >{t`Change sponsor`}</Button>
          <Button
            disabled={busy}
            variant="outline"
            onClick={() => {
              void act({ type: "revoke", generation });
            }}
          >{t`Revoke access`}</Button>
        </>
      )}
    </div>
  );
};

export const TeammatesPending = () => {
  const { t } = useLingui();
  return (
    <CalmPage>
      <PageHeader title={t`Teammates`} />
      <CalmSkeleton />
    </CalmPage>
  );
};
const TeammateCard = ({ team, admin }: { team: Teammates; admin: boolean }) => {
  const { t } = useLingui();
  const { page } = team;
  if (!page) {
    return null;
  }
  const display = page.mailbox?.display ?? "Nova";
  return (
    <Card variant="outline">
      <CardHeader>
        <CardTitle>
          <div {...stylex.props(styles.row)}>
            <AgentOrb palette="dusk" size="sm" />
            {t`SDR — ${display}`}
          </div>
        </CardTitle>
        <CardDescription>{t`Drafts replies to interested prospects.`}</CardDescription>
        <CardAction>
          {!page.hired && admin && (
            <Button
              disabled={team.busy}
              onClick={() => {
                void team.act({ type: "hire" });
              }}
            >{t`Hire Nova`}</Button>
          )}
          {page.status === "active" && page.sponsor && !page.mailbox && (
            <EmailSetup team={team} />
          )}
        </CardAction>
      </CardHeader>
      {page.hired && (
        <CardContent>
          <div {...stylex.props(styles.stack)}>
            <Controls team={team} admin={admin} />
            {page.mailbox && (
              <Text>
                {page.mailbox.display} · {page.mailbox.address}
              </Text>
            )}
            <Text>{t`Wakes when a prospect replies. You approve each draft before it goes out.`}</Text>
            {page.sponsor && page.mailbox && <Activity team={team} />}
          </div>
        </CardContent>
      )}
    </Card>
  );
};
export const TeammatesPage = ({ admin }: { admin: boolean }) => {
  const { t } = useLingui();
  const team = useTeammates();
  const { page } = team;

  if (!page && !team.failed) {
    return <TeammatesPending />;
  }
  return (
    <CalmPage>
      <div {...stylex.props(pageText.text)}>
        <PageHeader
          title={
            page && !page.hired && admin
              ? t`Hire your first teammate`
              : t`Teammates`
          }
        />
        {team.failed && <Text>{t`Refresh the page and try again.`}</Text>}
        <Button variant="link" asChild>
          <Link to="/agents">{t`Manage agents`}</Link>
        </Button>
        {page && !page.hired && !admin && (
          <Text>{t`Your organization hasn’t hired a teammate yet.`}</Text>
        )}
        {page && (page.hired || admin) && (
          <TeammateCard team={team} admin={admin} />
        )}
      </div>
    </CalmPage>
  );
};
