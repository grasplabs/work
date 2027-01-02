import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { TriggerBlock } from "./overview.ts";

// Why a live workflow starts nothing, in one sentence, on its row and its
// page: its trigger waits for an admin to allow it (by what it is), gets no
// email (and waits for an admin too), doesn't fill in what a run asks for, or can't start it at all
// (refused, stopped, its source deleted).

const waitingWords: Readonly<Record<TriggerKind, MessageDescriptor>> = {
  email: msg`Waiting for an admin to allow its email trigger`,
  schedule: msg`Waiting for an admin to allow its schedule`,
  connector: msg`Waiting for an admin to allow its connection trigger`,
  webhook: msg`Waiting for an admin to allow its webhook`,
};

const blockWords: Readonly<
  Record<Exclude<TriggerBlock["why"], "waiting">, MessageDescriptor>
> = {
  inboxless: msg`Incoming email isn’t set up, so no email reaches it`,
  inboxlessWaiting: msg`Incoming email isn’t set up, and its email trigger awaits approval`,
  unmet: msg`Its trigger doesn’t fit what it starts with`,
  refused: msg`Its trigger can't start it`,
};

export const triggerBlockText = (
  { kind, why }: TriggerBlock,
  i18n: I18n
): string => i18n._(why === "waiting" ? waitingWords[kind] : blockWords[why]);
