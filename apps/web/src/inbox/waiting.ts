import type { BrainContestedFact } from "@grasp-os/shared/brain-memories";
import type { PendingAction, UnknownOutcome } from "@grasp-os/shared/connect";
import type { DecisionView } from "@grasp-os/shared/decisions";
import type { HeldStart } from "@grasp-os/shared/held-starts";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type {
  BindingApprovalItem,
  SignInAgainItem,
  SkillShareItem,
} from "@grasp-os/shared/waiting";

import type { PendingRequests } from "../activity/pending.tsx";
import type { Loaded } from "../load-from-core.tsx";
import type { Outcomes } from "./everyones-outcomes.ts";
import type { NotificationsPage } from "./notifications-page.ts";

// What waits on the person, as the inbox reads it (`read-waiting.ts`),
// apart from how it shows it.

/**
 * What the inbox read of what waits on the person (core's feed of it,
 * `session.waiting`), each part on its own: one core couldn't read says
 * so in its place.
 */
export interface Waiting {
  held: Loaded<PendingAction[]>;
  /** Calls of the person's whose answer was lost, for them to say what became of each. */
  outcomes: Loaded<UnknownOutcome[]>;
  /** The latest page of the person's notifications. */
  notifications: Loaded<NotificationsPage>;
  /** Connections whose access ran out, among those the person may sign in to again. */
  reconnect: Loaded<SignInAgainItem[]>;
  /** Admins only. */
  requests: Loaded<PendingRequests> | undefined;
  /** Decisions of workflows' runs that wait for the person's answer. */
  decisions: Loaded<DecisionView[]>;
  /** Starts of workflows the person's chats' agents asked for, held for them to confirm. */
  heldStarts: Loaded<HeldStart[]>;
  /** Versions of workflows whose bindings no admin approved, so their starts are refused. Admins only. */
  bindings?: Loaded<BindingApprovalItem[]>;
  /** Asks to share a skill with the company or a team, which an admin decides. Admins only. */
  skillShares?: Loaded<SkillShareItem[]>;
  /** Everyone's open calls of unknown outcome, to follow up. The organization's admins, on the inbox's page only. */
  everyonesOutcomes?: Loaded<Outcomes>;
  /** Facts sources disagree on that nobody settled, which are the person's to settle (`conflicts.ts`). */
  conflicts?: Loaded<BrainContestedFact[]>;
  /** The entity that is the person themselves, which a conflict about them names as "You". */
  ownEntity?: string | null;
}

/** Who counts what waits: what they may act on follows from their role. */
export type Viewer = Pick<Identity, "role">;

/** Whether permission requests wait on this person: admins decide them. */
export const decidesRequests = (viewer: Viewer): boolean =>
  isAdmin(viewer.role);
