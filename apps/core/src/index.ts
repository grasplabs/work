// What core's Worker exports, each loading its code on first use, so a
// new isolate evaluates only what its first event needs: an object woken
// there its own class's code (platform/lazy-object.ts), a request what answers
// it (entry.ts, and the routes only for a request that isn't for one of the
// frontend's files), a message mail receiving. Core's bundle splits at
// each `import()` (apps/core/build-steps/bundle.ts), so this module imports
// nothing heavier than the shells (scripts/release/startup-size.ts holds it
// to it).
// oxlint-disable max-classes-per-file -- one line per class: the Worker's exports, each a shell (platform/lazy-object.ts)
import { lazyObject } from "./platform/lazy-object.ts";

export class App extends lazyObject(
  async () => await import("./apps/app.ts"),
  "App"
) {}
export class AppPreview extends lazyObject(
  async () => await import("./apps/drafts/preview.ts"),
  "AppPreview"
) {}
export class Teammate extends lazyObject(
  async () => await import("./teammates/teammate.ts"),
  "Teammate"
) {}
export class DraftWatch extends lazyObject(
  async () => await import("./workflows/draft-object.ts"),
  "DraftWatch"
) {}
export class ConnectorDraft extends lazyObject(
  async () => await import("./connections/connector-draft.ts"),
  "ConnectorDraft"
) {}
export class Clock extends lazyObject(
  async () => await import("./clock/clock.ts"),
  "Clock"
) {}
export class WorkflowClock extends lazyObject(
  async () => await import("./clock/workflow-clock.ts"),
  "WorkflowClock"
) {}
export class AuditLog extends lazyObject(
  async () => await import("./audit/log.ts"),
  "AuditLog"
) {}
export class Builtins extends lazyObject(
  async () => await import("./builtins/builtins.ts"),
  "Builtins"
) {}
export class Onboarding extends lazyObject(
  async () => await import("./onboarding/object.ts"),
  "Onboarding"
) {}
export class DataStore extends lazyObject(
  async () => await import("./data-stores/data-store.ts"),
  "DataStore"
) {}
export class Embedder extends lazyObject(
  async () => await import("@grasp-os/embed/embedder"),
  "Embedder"
) {}
export class ActionInvocation extends lazyObject(
  async () => await import("./apps/functions/action-invocation.ts"),
  "ActionInvocation"
) {}
export class ChatState extends lazyObject(
  async () => await import("@grasp-os/chat/state"),
  "ChatState"
) {}
export class ChatSession extends lazyObject(
  async () => await import("./chat/session.ts"),
  "ChatSession"
) {}
export class ChannelConversation extends lazyObject(
  async () => await import("./channels/conversation.ts"),
  "ChannelConversation"
) {}
// The Brain's store, registered here: the one import of it in core
// (src/brain/index.ts reaches it through its contract).
export class BrainStore extends lazyObject(
  async () => await import("./brain/store.ts"),
  "BrainStore"
) {}
export class WorkflowRuns extends lazyObject(
  async () => await import("./workflows/run-object.ts"),
  "WorkflowRuns"
) {}
export class Workspace extends lazyObject(
  async () => await import("./chat/workspace.ts"),
  "Workspace"
) {}
export { ConnectionBinding } from "./connections/binding.ts";

export default {
  fetch: async (request: Request, env: Env, ctx: ExecutionContext) => {
    const { handleRequest } = await import("./entry.ts");
    return await handleRequest(request, env, ctx);
  },
  // Mail Email Routing sends to the organization's inbox, for workflows'
  // email triggers and runs' replies (see src/workflows/inbound-email.ts).
  email: async (message, env, ctx) => {
    const { handleEmail } = await import("./email-entry.ts");
    await handleEmail(message, env, ctx);
  },
  // No `scheduled`: core's maintenance runs on the client's clock, its own
  // alarm (src/clock/clock.ts), since a Workers for Platforms user Worker can't
  // have a clock.
} satisfies ExportedHandler<Env>;
