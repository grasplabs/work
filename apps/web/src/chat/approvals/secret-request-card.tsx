import type { ChatSecretRequest } from "@grasp-os/shared/chat-asks";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldLabel,
  FieldDescription,
} from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input, PasswordInput } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, LockIcon, ShieldAlertIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { useCoreAction } from "../../core/use-core-action.ts";
import { FailureLine } from "../failure-line.tsx";
import { useAnswersPause } from "./answer-pause.tsx";
import { RequestCard } from "./request-card.tsx";

const styles = stylex.create({
  row: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: space["2"],
  },
  actions: { display: "flex", justifyContent: "flex-end", gap: space["2"] },
});

export const SecretRequestCard = ({
  chatId,
  request,
}: {
  chatId: string;
  request: ChatSecretRequest;
}) => {
  const { callId, target, label, reason, fields, readOutside, helpUrl } =
    request;
  const pause = useAnswersPause();
  const { busy, run, failure } = useCoreAction();
  const submitting = useRef(false);
  const [answer, setAnswer] = useState<Record<string, string> | null>();
  const masks = request.state === "pending" ? answer : request.masks;
  if (request.state === "declined" || masks === null) {
    return (
      <Text color="muted">
        <Trans>Request declined</Trans>
      </Text>
    );
  }
  if (request.state === "saved" || masks !== undefined) {
    return (
      <Badge icon={LockIcon} variant="secondary">
        {target}{" "}
        {fields
          .filter((field) => field.secret)
          .map((field) => masks?.[field.name] ?? "…")
          .join(" ")}
      </Badge>
    );
  }
  const disabled = busy || pause.held;
  const respond = async (form?: HTMLFormElement) => {
    if (disabled || submitting.current) {
      return;
    }
    submitting.current = true;
    pause.hold();
    const result = await run(async (session) => {
      if (!form) {
        await session.chats.declineSecret(chatId, callId, target);
        return null;
      }
      const data = new FormData(form);
      const values = Object.fromEntries(
        fields.map(({ name }) => {
          const value = data.get(name);
          return [name, typeof value === "string" ? value : ""];
        })
      );
      return await session.chats.submitSecret(chatId, callId, target, values);
    });
    if (result === undefined) {
      submitting.current = false;
    } else {
      setAnswer(result);
    }
  };
  return (
    <RequestCard
      defaultOpen
      label={label}
      lead={label}
      rest={target}
      mark={<Icon icon={LockIcon} />}
      warning={readOutside}
    >
      <div {...stylex.props(styles.row)}>
        <Badge>{target}</Badge>
        <Text size="sm" color="secondary">
          {fields.some((field) => !field.secret) ? (
            <Trans>Shared</Trans>
          ) : (
            <Trans>Personal</Trans>
          )}
        </Text>
        {!readOutside && helpUrl !== undefined ? (
          <Badge asChild variant="outline">
            <a href={helpUrl} target="_blank" rel="noopener noreferrer">
              {new URL(helpUrl).hostname}
            </a>
          </Badge>
        ) : null}
      </div>
      <Text>{reason}</Text>
      {readOutside ? (
        <Alert variant="warning" icon={ShieldAlertIcon}>
          <AlertDescription>
            <Trans>
              This chat read external content. Check the service and the request
              before sharing any details.
            </Trans>
          </AlertDescription>
        </Alert>
      ) : null}
      <Form
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault();
          void respond(event.currentTarget);
        }}
      >
        {fields.map(({ name, label: fieldLabel, placeholder, secret }) => {
          const Control = secret ? PasswordInput : Input;
          return (
            <Field key={name}>
              <FieldLabel>{secret ? fieldLabel : name}</FieldLabel>
              <Control
                name={name}
                required
                autoComplete="off"
                {...(placeholder === undefined ? {} : { placeholder })}
              />
              {secret ? null : (
                <FieldDescription>
                  <Trans>This field will be visible in chat.</Trans>
                </FieldDescription>
              )}
            </Field>
          );
        })}
        <div {...stylex.props(styles.row)}>
          <Icon icon={ShieldAlertIcon} />
          <Text size="sm" color="muted">
            <Trans>
              Kept out of chat — encrypted directly in Grasp Connect
            </Trans>
          </Text>
        </div>
        <FailureLine>{failure}</FailureLine>
        <div {...stylex.props(styles.actions)}>
          <Button
            type="button"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              void respond();
            }}
          >
            <Trans>Decline</Trans>
          </Button>
          <Button type="submit" disabled={disabled}>
            <Trans>Save securely</Trans>
          </Button>
        </div>
      </Form>
    </RequestCard>
  );
};
