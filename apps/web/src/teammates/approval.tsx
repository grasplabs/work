import type {
  TeammateApprovalProposal,
  TeammateAction,
} from "@grasp-os/shared/teammate-actions";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@grasp-os/ui/components/card";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { useCore } from "../use-core.ts";

const styles = stylex.create({
  body: { display: "grid", gap: space["4"] },
  message: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  actions: { display: "flex", gap: space["2"], flexWrap: "wrap" },
});
export const Approval = ({
  proposal,
  display,
}: {
  proposal: TeammateApprovalProposal;
  display: string;
}) => {
  const { t } = useLingui();
  const { id, digest, contact, original, badge, subject } = proposal;
  const [body, setBody] = useState(proposal.body);
  const [editing, setEditing] = useState(false);
  const core = useCore();
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const act = async (
    action: Extract<TeammateAction, { type: "approve" | "skip" }>
  ) => {
    setBusy(true);
    setFailed(false);
    try {
      const accepted = await core.withSession(
        async (session) => await session.waiting.decideTeammate(action)
      );
      setFailed(!accepted);
      await router.invalidate();
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const badges = {
    verified: t`Shared by a colleague`,
    shared: t`Shared by a colleague`,
    outside: t`Outside read-only`,
    unverified: t`Couldn't verify`,
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>{subject}</CardTitle>
        <CardDescription>
          {contact} · {badges[badge]}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.message)}>
            <Text>{original}</Text>
          </div>
          <Text weight="medium" color="default">{t`${display}’s reply`}</Text>
          {editing ? (
            <Textarea
              aria-label={t`${display}’s reply`}
              value={body}
              onValueChange={setBody}
              disabled={busy}
            />
          ) : (
            <div {...stylex.props(styles.message)}>
              <Text>{body}</Text>
            </div>
          )}
          {failed && <Text>{t`Check the latest draft and try again.`}</Text>}
        </div>
      </CardContent>
      <CardFooter>
        <div {...stylex.props(styles.actions)}>
          <Button
            disabled={busy || body.trim() === ""}
            onClick={() => {
              void act({ type: "approve", id, digest, body });
            }}
          >{t`Approve`}</Button>
          {!editing && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setEditing(true);
              }}
            >{t`Edit`}</Button>
          )}
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() => {
              void act({ type: "skip", id, digest });
            }}
          >{t`Skip`}</Button>
        </div>
      </CardFooter>
    </Card>
  );
};
