import { workflowSchemaUrl } from "@grasp-os/shared/definition-formats";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import {
  approvalAlias,
  approvalContract,
  modelContract,
} from "./workflow-edit.ts";

// The example a builder can start a workflow from: small, and with one of
// each thing worth knowing, an AI step, a check with two paths, a person's
// approval, an early finish and a stop. An urgent reply comes out only once
// approved: a decline is an answer, so the run finishes with no reply; no
// answer in time needs someone's attention, so it stops the run. What it
// declares is as the canvas declares it, so it goes with the last step that
// needs it.

/** What the example is called, on its button and once made. */
export const exampleTitle = msg`Draft customer replies`;

/** The example's definition, its words in the builder's language. */
export const exampleSource = (i18n: I18n): string =>
  JSON.stringify(
    {
      $schema: workflowSchemaUrl,
      args: { kind: "object", fields: { message: { kind: "string" } } },
      bindings: {
        model: { contract: modelContract },
        decisions: { [approvalAlias]: { contract: approvalContract } },
      },
      steps: [
        {
          type: "generate",
          id: "triage",
          title: i18n._(msg`Review the request`),
          instructions: i18n._(
            msg`Read the customer's message. Draft a short reply and flag urgent requests.`
          ),
          input: { message: { $expr: "args.message" } },
          returns: {
            kind: "object",
            fields: { urgent: { kind: "boolean" }, reply: { kind: "string" } },
          },
        },
        {
          type: "if",
          id: "priority",
          title: i18n._(msg`Is it urgent?`),
          condition: { $expr: "triage.urgent" },
          // oxlint-disable-next-line unicorn/no-thenable -- the workflow's Yes branch
          then: [
            {
              type: "decide",
              id: "approval",
              title: i18n._(msg`Ask for approval`),
              decision: approvalAlias,
              recipients: ["role:admin"],
              prompt: i18n._(msg`Is this reply ready to send?`),
              input: { reply: { $expr: "triage.reply" } },
              timeout: "1 day",
            },
            {
              type: "if",
              id: "answerCheck",
              title: i18n._(msg`Did time run out?`),
              condition: { $expr: "approval.timedOut" },
              // oxlint-disable-next-line unicorn/no-thenable -- the workflow's Yes branch
              then: [
                {
                  type: "raise",
                  id: "noAnswer",
                  title: i18n._(msg`No answer`),
                  error: {
                    code: "reply.not_answered",
                    message: i18n._(
                      msg`Nobody answered in time. Review the reply before trying again.`
                    ),
                  },
                },
              ],
              else: [],
            },
            {
              type: "if",
              id: "approvalCheck",
              title: i18n._(msg`Was it approved?`),
              condition: {
                $expr: "approval.timedOut === false && approval.approved",
              },
              // oxlint-disable-next-line unicorn/no-thenable -- the workflow's Yes branch
              then: [],
              else: [
                {
                  type: "end",
                  id: "declined",
                  title: i18n._(msg`Finish without a reply`),
                  // Said, not left out: a detail an early end lacks is
                  // filled in from End as End changes (early-ends.ts), which
                  // would give back the very reply that was declined.
                  result: { reply: null },
                },
              ],
            },
          ],
          else: [],
        },
      ],
      returns: {
        kind: "object",
        fields: { reply: { kind: "string", nullable: true } },
      },
      result: { reply: { $expr: "triage.reply" } },
    },
    null,
    2
  );
