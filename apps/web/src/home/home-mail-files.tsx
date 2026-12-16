import { attachmentLimits } from "@grasp-os/shared/connector-attachments";
import { hasDraft } from "@grasp-os/shared/home-preferences";
import {
  runFileSaveExtensions,
  runFileTypes,
} from "@grasp-os/shared/run-files";
import {
  Attachment,
  AttachmentAction,
  AttachmentActions,
  AttachmentContent,
  AttachmentDescription,
  AttachmentGroup,
  AttachmentMedia,
  AttachmentTitle,
} from "@grasp-os/ui/components/attachment";
import { Button } from "@grasp-os/ui/components/button";
import {
  Icon,
  PaperclipIcon,
  RefreshCwIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { useRef } from "react";

import { fileMediaType } from "../chat/chat-files.tsx";
import { codeText } from "../error-words.ts";
import { formatBytes } from "../format.ts";
import type { MailReply } from "./home-mail-stack.ts";

export interface MailFile {
  key: string;
  file: File;
  revision: string;
  controller: AbortController;
  status:
    | { state: "uploading" }
    | { state: "error"; reason: string }
    | { state: "done"; attachmentId: string; name: string };
}

export const fitsReply = (files: readonly File[]) =>
  files.length <= attachmentLimits.files &&
  files.every((file) => file.size <= attachmentLimits.fileBytes) &&
  files.reduce((total, file) => total + file.size, 0) <=
    attachmentLimits.totalBytes;

interface FileTools {
  reply: MailReply;
  disabled: boolean;
}

const acceptedFiles = [
  ...runFileTypes,
  ...Object.values(runFileSaveExtensions)
    .flat()
    .map((extension) => `.${extension}`),
].join(",");

export const AttachFiles = ({
  reply,
  disabled,
  sending,
}: FileTools & { sending: boolean }) => {
  const { t } = useLingui();
  const picker = useRef<HTMLInputElement>(null);
  if (!sending || !reply.prepared?.recipients || !hasDraft(reply.prepared)) {
    return null;
  }
  return (
    <>
      <input
        hidden
        ref={picker}
        type="file"
        multiple
        accept={acceptedFiles}
        aria-label={t`Attach files`}
        disabled={disabled}
        onChange={(event) => {
          const files = [...(event.currentTarget.files ?? [])];
          event.currentTarget.value = "";
          reply.attach(files);
        }}
      />
      <Button
        size="icon"
        variant="outline"
        aria-label={t`Attach files`}
        disabled={disabled}
        onClick={() => picker.current?.click()}
      >
        <Icon icon={PaperclipIcon} />
      </Button>
    </>
  );
};

export const MailFiles = ({ reply, disabled }: FileTools) => {
  const { t } = useLingui();
  const { files } = reply;
  const locked = disabled || reply.work.uncertain === reply.prepared?.revision;
  if (files.length === 0) {
    return null;
  }
  return (
    <AttachmentGroup aria-label={t`Files`}>
      {files.map((item) => {
        const { file, status } = item;
        const name = status.state === "done" ? status.name : file.name;
        const size = formatBytes(file.size);
        let label = t`Ready`;
        if (status.state === "error") {
          label = status.reason;
        } else if (status.state === "uploading") {
          label = t`Uploading…`;
        }
        return (
          <Attachment key={item.key} size="sm" state={status.state}>
            <AttachmentMedia type={fileMediaType(file.name) ?? file.type} />
            <AttachmentContent>
              <AttachmentTitle>{name}</AttachmentTitle>
              <AttachmentDescription>
                <output>
                  {size} · {label}
                </output>
              </AttachmentDescription>
            </AttachmentContent>
            <AttachmentActions>
              {status.state === "error" ? (
                <AttachmentAction
                  disabled={locked}
                  aria-label={t`Retry uploading ${name}`}
                  onClick={() => {
                    reply.retry(item);
                  }}
                >
                  <Icon icon={RefreshCwIcon} />
                </AttachmentAction>
              ) : null}
              <AttachmentAction
                disabled={locked}
                aria-label={t`Remove ${name}`}
                onClick={() => {
                  reply.remove(item);
                }}
              >
                <Icon icon={XIcon} />
              </AttachmentAction>
            </AttachmentActions>
          </Attachment>
        );
      })}
    </AttachmentGroup>
  );
};

export const useFileHold = (files: readonly MailFile[]) => {
  const { t } = useLingui();
  if (!fitsReply(files.map((item) => item.file))) {
    return codeText("home.attachment_limit", "");
  }
  const problem = files.find(({ status }) => status.state === "error");
  if (problem?.status.state === "error") {
    return problem.status.reason;
  }
  return files.some(({ status }) => status.state === "uploading")
    ? t`Wait for your files to finish uploading before sending.`
    : undefined;
};
