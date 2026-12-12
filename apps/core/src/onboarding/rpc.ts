import { dayOf } from "@grasp-os/shared/admin/org-record";
import { actorOf } from "@grasp-os/shared/audit";
import type {
  DirectoryPeople,
  DirectorySuite,
  OnboardingDirectory,
  OnboardingDirectoryAccount,
} from "@grasp-os/shared/directory";
import type {
  DocumentPlace,
  OnboardingPlaces,
  PlaceItem,
  PlaceItemsInput,
  PlacesSuite,
  SharePlaceFileInput,
} from "@grasp-os/shared/document-places";
import type {
  HrCredentials,
  HrPeople,
  HrPlatform,
  OnboardingHr,
} from "@grasp-os/shared/hr";
import {
  linksTakenSchema,
  onboardingErrors,
  planSchema,
  programmeWeeks,
  rosterSchema,
  settleSchema,
} from "@grasp-os/shared/onboarding";
import type {
  LinkToSend,
  OnboardingApi,
  OnboardingReview,
  OnboardingView,
  PlanInput,
  Programme,
  RosterInput,
  SettleChoice,
} from "@grasp-os/shared/onboarding";
import {
  correctAddressSchema,
  nudgeSchema,
} from "@grasp-os/shared/onboarding-campaign";
import type { Campaign, Nudged } from "@grasp-os/shared/onboarding-campaign";
import { setupChoicesSchema } from "@grasp-os/shared/onboarding-choices";
import type {
  SetupChoices,
  SetupChoicesInput,
} from "@grasp-os/shared/onboarding-choices";
import {
  documentErrors,
  shareDocumentSchema,
} from "@grasp-os/shared/onboarding-documents";
import type {
  OnboardingDocument,
  ShareDocumentInput,
} from "@grasp-os/shared/onboarding-documents";
import {
  flowOpening,
  flowScreens,
  onboardingBehind,
  setupPlaceSchema,
} from "@grasp-os/shared/onboarding-flow";
import type {
  OnboardingFlow,
  SetupPlace,
  SetupStepId,
} from "@grasp-os/shared/onboarding-flow";
import { isAdmin, requireAdmin } from "@grasp-os/shared/roles";
import { uploadMaxBytes } from "@grasp-os/shared/uploads";
import { waitUntil } from "cloudflare:workers";
import { z } from "zod";

import { CoreRpcTarget } from "../rpc-target.ts";
import { withPerson } from "../session-check.ts";
import type { SessionCheck } from "../session-check.ts";
import { intoMembersTeams, syncTeams } from "../staff-list-teams.ts";
import {
  inProgramme,
  nextReport,
  programmeWeek,
  reportWindow,
  todayUtc,
} from "./cadence.ts";
import { gateOpen, gateView, openAsFinished } from "./gate.ts";
import { mondayOf } from "./rules.ts";
import { onboardingStore } from "./store-stub.ts";
import { summaryOf } from "./summary.ts";

// The onboarding over `/rpc`. The company's admin (and Grasp's staff,
// whose access is the admin role) gives the store who works where and the
// plan, and reads back numbers per team, never anyone's words; and takes
// everyone's own link, to send themselves as well (the threat model's L3:
// a link opens only for the account whose address it was sent to, signed
// in with the company's sign-in, whoever holds it; GRA-1790). At the end it
// settles the steps people told two ways and nobody could explain, never
// told who said which. What only Grasp's staff do is a command from
// Grasp's admin (admin-command.ts). The admin also shares documents,
// each read at once (documents.ts). Everything that comes in is checked
// against the shared schemas before the store sees it. Its programme
// (when it began, and where it stands) is for everyone signed in, for the
// weekly report: the plan's first week and the stage, and nothing of the plan
// or the roster past them. With it go the suites the kickoff says the
// company works in, which tell every member why a connection is
// recommended, and nothing else the kickoff said (GRA-2302). Who works where can also come from the
// organization's directory, connected here and read for the admin's
// browser to make the roster of (directory.ts); documents from where
// they live, picked in the admin's browser (document-places.ts); and who
// leads which team from its HR platform, the same way (hr.ts).

/** Why a team takes no nudge, as the admin is told. */
const nudgeRefusals = {
  no_team: "onboarding.no_team",
  not_now: "onboarding.not_now",
  nudged_today: "onboarding.nudged_today",
  nobody: "onboarding.nobody_to_nudge",
  no_mail: "onboarding.no_mail",
} as const;

/** Why someone's address isn't corrected, as the admin is told. */
const addressRefusals = {
  not_found: "onboarding.not_found",
  none_failed: "onboarding.no_failed_mail",
  // An erased person's address: refused as any address the list can't take.
  kept_out: "onboarding.invalid",
} as const;

/** The onboarding, for the client's admin. */
export class OnboardingRpc extends CoreRpcTarget implements OnboardingApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async behind(): Promise<boolean> {
    return await withPerson(this.#check, async (person) => {
      const store = onboardingStore(this.#env);
      const [{ flow }, place, open] = await Promise.all([
        store.flow(),
        store.place(),
        gateOpen(this.#env),
      ]);
      const admin = isAdmin(person.role);
      // Every screen finished and the gate still closed: the opening the
      // last screen made (`finishSteps`) may have failed. Made again here,
      // as it would have been, where the object still says so; a gate
      // opened before, and closed again by staff, stays closed
      // (`openAsFinished`). It holds nobody up: failing again, it is made
      // the next time this is asked.
      if (
        !open &&
        admin &&
        flowOpening(flow) === "finished" &&
        flowScreens(flow).every((screen) => place.done.includes(screen))
      ) {
        try {
          if (await store.opensAsFinished()) {
            await openAsFinished(this.#env, actorOf(person));
          }
        } catch {
          // Made the next time this is asked.
        }
      }
      // Everyone goes on once the gate is open; while it is closed, an
      // admin who finished every screen of a flow that opens as they do,
      // and Grasp's staff once every screen is finished, either way.
      return onboardingBehind({
        flow,
        done: place.done,
        open,
        admin,
        staff: person.staff,
      });
    });
  }

  async programme(): Promise<Programme | null> {
    return await withPerson(this.#check, async () => {
      const now = new Date().toISOString();
      const view = await onboardingStore(this.#env).view(now);
      if (view.plan === null) {
        return null;
      }
      const { stage } = summaryOf(
        view,
        await gateView(this.#env, view, now),
        now
      );
      const start = mondayOf(view.plan.start);
      const today = todayUtc(new Date(now));
      const week = programmeWeek(start, today);
      return {
        start,
        weeks: programmeWeeks,
        stage: stage === "none" ? null : stage,
        today,
        week,
        inProgramme: inProgramme(week),
        nextReport: nextReport(start, today),
        reportWindow: reportWindow(start, today),
        // The suites alone: the kickoff's places and words stay the admin's.
        suites: [...view.context.suites],
      };
    });
  }

  async view(): Promise<OnboardingView> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await onboardingStore(this.#env).view();
    });
  }

  async saveRoster(roster: RosterInput): Promise<OnboardingView> {
    return await this.#keepRoster(roster, false);
  }

  async confirmRoster(roster: RosterInput): Promise<OnboardingView> {
    return await this.#keepRoster(roster, true);
  }

  async #keepRoster(
    roster: RosterInput,
    confirmed: boolean
  ): Promise<OnboardingView> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { readDirectoriesNow } = await import("../directory-people.ts");
      const { eraseOwedClaimsQuietly } = await import("./new-brain.ts");
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        rosterSchema,
        roster
      );
      const by = actorOf(person);
      // The list names the members' teams (GRA-2055): each of its teams
      // keeps one id from the first save that names it (a members' team's,
      // one the store holds, or a new one core makes); a confirm makes and
      // names its members' teams under those ids, in order with every other
      // confirm and rename (`syncTeams`). A confirm changes no membership.
      const store = onboardingStore(this.#env);
      const { roster: named, minted } = await intoMembersTeams(
        this.#env,
        parsed,
        { held: async () => await store.heldTeams() }
      );
      const view = await store.saveRoster(named, by, { confirmed, minted });
      // Teams it made are filled from the directory now, by the daily
      // read itself, in the background: the admin's confirm neither waits
      // for the read nor fails with it (GRA-2248).
      if (confirmed && (await syncTeams(this.#env, by))) {
        waitUntil(readDirectoriesNow(this.#env));
      }
      // A team the save took under seven loses its claims in the Brain now,
      // not only by core's clock (onboarding/new-brain.ts).
      await eraseOwedClaimsQuietly(this.#env);
      return view;
    });
  }

  async directory(): Promise<OnboardingDirectory | null> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { onboardingDirectory } = await import("./directory.ts");
      return await onboardingDirectory(this.#env, person);
    });
  }

  async directoryAccounts(): Promise<OnboardingDirectoryAccount[]> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { onboardingDirectoryAccounts } = await import("./directory.ts");
      return await onboardingDirectoryAccounts(this.#env, person);
    });
  }

  async connectOtherDirectory(
    suite: DirectorySuite,
    domain: string | null,
    returnTo: string
  ): Promise<{ url: string }> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { connectOtherDirectory } = await import("./directory.ts");
      return await connectOtherDirectory(this.#env, person, {
        suite,
        domain,
        returnTo,
      });
    });
  }

  async readDirectoryAccount(connectionId: unknown): Promise<DirectoryPeople> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { readDirectoryAccount } = await import("./directory.ts");
      return await readDirectoryAccount(this.#env, person, connectionId);
    });
  }

  async connectDirectory(
    suite: DirectorySuite,
    returnTo: string
  ): Promise<{ url: string }> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { connectDirectory } = await import("./directory.ts");
      return await connectDirectory(this.#env, person, suite, returnTo);
    });
  }

  async readDirectory(): Promise<DirectoryPeople> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { readOnboardingDirectory } = await import("./directory.ts");
      return await readOnboardingDirectory(this.#env, person);
    });
  }

  async documentPlaces(): Promise<OnboardingPlaces | null> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { onboardingPlaces } = await import("./document-places.ts");
      return await onboardingPlaces(this.#env, person);
    });
  }

  async connectDocumentPlaces(
    suite: PlacesSuite,
    returnTo: string
  ): Promise<{ url: string }> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { connectPlaces } = await import("./document-places.ts");
      return await connectPlaces(this.#env, person, suite, returnTo);
    });
  }

  async listDocumentPlaces(): Promise<DocumentPlace[]> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { listPlaces } = await import("./document-places.ts");
      return await listPlaces(this.#env, person);
    });
  }

  async placeItems(
    input: PlaceItemsInput
  ): Promise<{ items: PlaceItem[]; next: string | null }> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { placeItems } = await import("./document-places.ts");
      return await placeItems(this.#env, person, input);
    });
  }

  async sharePlaceFile(
    input: SharePlaceFileInput
  ): Promise<OnboardingDocument> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { sharePlaceFile } = await import("./document-places.ts");
      return await sharePlaceFile(this.#env, person, input);
    });
  }

  async hrPlatform(): Promise<OnboardingHr | null> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { onboardingHr } = await import("./hr.ts");
      return await onboardingHr(this.#env, person);
    });
  }

  async connectHrPlatform(
    platform: HrPlatform,
    credentials: HrCredentials
  ): Promise<OnboardingHr> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { connectHr } = await import("./hr.ts");
      return await connectHr(this.#env, person, platform, credentials);
    });
  }

  async readHrPlatform(): Promise<HrPeople> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { readOnboardingHr } = await import("./hr.ts");
      return await readOnboardingHr(this.#env, person);
    });
  }

  async savePlan(plan: PlanInput): Promise<OnboardingView> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        planSchema,
        plan
      );
      if (parsed.start < dayOf(new Date().toISOString())) {
        throw onboardingErrors.create("onboarding.past");
      }
      const store = onboardingStore(this.#env);
      const { roster } = await store.view();
      if (roster === null) {
        throw onboardingErrors.create("onboarding.no_roster");
      }
      const saved = await store.savePlan(parsed, actorOf(person));
      // What is due under it goes now, as a plan whose first moment has
      // passed already says: the alarm only looks again within the hour.
      const sent = await store.releaseDue();
      return sent.length === 0 ? saved : await store.view();
    });
  }

  async review(): Promise<OnboardingReview> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await onboardingStore(this.#env).review();
    });
  }

  async settle(work: string, holds: SettleChoice): Promise<OnboardingReview> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        settleSchema,
        { work, holds }
      );
      const review = await onboardingStore(this.#env).settle(
        parsed.work,
        parsed.holds,
        actorOf(person)
      );
      if (review === null) {
        throw onboardingErrors.create("onboarding.no_difference");
      }
      return review;
    });
  }

  async links(): Promise<LinkToSend[]> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await onboardingStore(this.#env).linksToSend();
    });
  }

  async linksTaken(people: string[]): Promise<void> {
    await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        linksTakenSchema,
        people
      );
      await onboardingStore(this.#env).linksTaken(parsed, actorOf(person));
    });
  }

  async campaign(): Promise<Campaign | null> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const now = new Date().toISOString();
      const store = onboardingStore(this.#env);
      const campaign = await store.campaign(now);
      if (campaign === null) {
        return null;
      }
      // How much Grasp knows, as the gate counts it: the same numbers staff give the go by.
      const { known, threshold, ready } = await gateView(
        this.#env,
        await store.view(now),
        now
      );
      return { ...campaign, known, threshold, ready };
    });
  }

  async nudge(team: string): Promise<Nudged> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        nudgeSchema,
        team
      );
      const nudged = await onboardingStore(this.#env).nudge(
        parsed,
        actorOf(person)
      );
      if (typeof nudged === "string") {
        throw onboardingErrors.create(nudgeRefusals[nudged]);
      }
      return nudged;
    });
  }

  async openTeamLinks(team: string): Promise<number> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        nudgeSchema,
        team
      );
      const opened = await onboardingStore(this.#env).openTeamLinks(
        parsed,
        actorOf(person)
      );
      if (typeof opened === "string") {
        throw onboardingErrors.create(nudgeRefusals[opened]);
      }
      return opened.length;
    });
  }

  async correctAddress(person: string, email: string): Promise<void> {
    await withPerson(this.#check, async (admin) => {
      requireAdmin(admin);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        correctAddressSchema,
        { person, email }
      );
      const corrected = await onboardingStore(this.#env).correctAddress(
        parsed.person,
        parsed.email,
        actorOf(admin)
      );
      if (corrected !== "sent") {
        throw onboardingErrors.create(addressRefusals[corrected]);
      }
    });
  }

  async deleteKickoff(): Promise<void> {
    await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { eraseOwedKickoffs } = await import("./new-brain.ts");
      await onboardingStore(this.#env).deleteKickoff(actorOf(person));
      // Its source in the new Brain goes now; whatever fails is core's
      // clock's, and the admin may ask again.
      if (!(await eraseOwedKickoffs(this.#env))) {
        throw onboardingErrors.create("onboarding.kickoff_unfinished");
      }
    });
  }

  async eraseTeamsFromBrain(): Promise<void> {
    await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { eraseOwedRosters } = await import("./new-brain.ts");
      await onboardingStore(this.#env).eraseTeamsFromBrain(actorOf(person));
      // What the Brain kept goes now; whatever fails is core's clock's, and
      // the admin may ask again.
      if (!(await eraseOwedRosters(this.#env))) {
        throw onboardingErrors.create("onboarding.teams_unfinished");
      }
    });
  }

  async choices(): Promise<SetupChoices> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await onboardingStore(this.#env).choices();
    });
  }

  async saveChoices(choices: SetupChoicesInput): Promise<SetupChoices> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        setupChoicesSchema,
        choices
      );
      return await onboardingStore(this.#env).saveChoices(
        parsed,
        actorOf(person)
      );
    });
  }

  async flow(): Promise<OnboardingFlow> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { flow } = await onboardingStore(this.#env).flow();
      return flow;
    });
  }

  async place(): Promise<SetupPlace> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await onboardingStore(this.#env).place();
    });
  }

  async finishSteps(steps: SetupStepId[]): Promise<SetupPlace> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const parsed = onboardingErrors.parse(
        "onboarding.invalid",
        setupPlaceSchema,
        { done: steps }
      );
      const { place, opens } = await onboardingStore(this.#env).finishSteps(
        parsed.done,
        actorOf(person)
      );
      // The last screen of an onboarding that opens as its admin finishes
      // opens the company's Grasp, as its admin, where it was never
      // opened before.
      if (opens) {
        await openAsFinished(this.#env, actorOf(person));
      }
      return place;
    });
  }

  async documents(): Promise<OnboardingDocument[]> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await onboardingStore(this.#env).documents();
    });
  }

  async shareDocument(input: ShareDocumentInput): Promise<OnboardingDocument> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { shareDocument } = await import("./documents.ts");
      // Its own reason, before the schema's refusal says only "invalid".
      if (
        input.bytes instanceof Uint8Array &&
        input.bytes.byteLength > uploadMaxBytes
      ) {
        throw documentErrors.create("document.too_large");
      }
      const parsed = documentErrors.parse(
        "document.invalid",
        shareDocumentSchema,
        input
      );
      return await shareDocument(this.#env, person, parsed);
    });
  }

  async removeDocument(id: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      const { removeDocument } = await import("./documents.ts");
      const parsed = documentErrors.parse("document.invalid", z.string(), id);
      await removeDocument(this.#env, person, parsed);
    });
  }
}
