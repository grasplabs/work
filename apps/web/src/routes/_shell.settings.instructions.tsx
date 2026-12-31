import { isAdmin } from "@grasp-os/shared/roles";
import { Separator } from "@grasp-os/ui/components/separator";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { loadFromCore } from "../core/load-from-core.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { PageSkeletonSettings } from "../frame/skeletons/settings.tsx";
import { InstructionFileEditor } from "../settings/instruction-file.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";

// Settings → Instructions: what every chat starts with (core's
// skills/instruction-files.ts). Everyone writes their own, which only their own
// chats have; an admin also writes the company's context, which every chat
// has: how Grasp behaves (its instructions) and what is always true of the
// company (its facts), both in view at once, so nobody has to guess which
// is which. Core refuses anyone else.

const companyInstructions = { scope: "company", name: "instructions" } as const;
const companyFacts = { scope: "company", name: "facts" } as const;

const styles = stylex.create({
  // The company's two files, a hairline between them.
  company: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    rowGap: space["6"],
    minWidth: 0,
  },
});

const Instructions = () => {
  const { t } = useLingui();
  const { own, company } = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  return (
    <>
      <SettingsGroup
        description={t`How Grasp writes and works for you — tone, language, formatting. Private to you.`}
        title={t`Personal instructions`}
      >
        {own.state === "ready" ? (
          <InstructionFileEditor
            file={{ scope: "person", personId: identity.userId }}
            label={t`Personal instructions`}
            labelHidden
            placeholder={t`Reply concisely in Dutch using informal “je”. Put action items at the top.`}
            saved={own.data}
          />
        ) : (
          <NotLoadedState heading="h3" page={own} />
        )}
      </SettingsGroup>
      {company === undefined ? null : (
        <SettingsGroup
          description={t`What every chat in the company starts with. Only admins can change it.`}
          title={t`Company context`}
        >
          {company.state === "ready" ? (
            <div {...stylex.props(styles.company)}>
              <InstructionFileEditor
                description={t`Rules every chat follows — tone of voice, sign-offs, and company policies.`}
                file={companyInstructions}
                label={t`How Grasp behaves`}
                placeholder={t`Write in a friendly, businesslike tone. Sign off client emails with “Kind regards” and the company name. Never promise a delivery date.`}
                saved={company.data.instructions}
              />
              <Separator decorative />
              <InstructionFileEditor
                description={t`Always-true facts Grasp knows in every chat — products, team roles, pricing, and terminology.`}
                file={companyFacts}
                label={t`Company facts`}
                placeholder={t`We sell two plans: Basic at €49 and Plus at €99 a month. Sanne leads support. “Intake” means the first call with a new client.`}
                saved={company.data.facts}
              />
            </div>
          ) : (
            <NotLoadedState heading="h3" page={company} />
          )}
        </SettingsGroup>
      )}
    </>
  );
};

/** The person's own text, then, for an admin, the company's two. */
const InstructionsPending = () => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  const own = {
    rows: 1,
    title: t`Personal instructions`,
    described: 1,
    variant: "texts",
  } as const;
  const company = {
    rows: 2,
    title: t`Company context`,
    described: 1,
    variant: "texts",
  } as const;
  return (
    <PageSkeletonSettings
      sections={isAdmin(identity.role) ? [own, company] : [own]}
    />
  );
};

export const Route = createFileRoute("/_shell/settings/instructions")({
  pendingComponent: InstructionsPending,
  errorComponent: SettingsError,
  component: Instructions,
  loader: async ({ context: { core, identity } }) => {
    // The company's are for admins only: nobody else is asked.
    const [own, company] = await Promise.all([
      loadFromCore(
        core,
        async (session) =>
          await session.instructions.read({
            scope: "person",
            personId: identity.userId,
          })
      ),
      isAdmin(identity.role)
        ? loadFromCore(core, async (session) => {
            const [instructions, facts] = await Promise.all([
              session.instructions.read(companyInstructions),
              session.instructions.read(companyFacts),
            ]);
            return { instructions, facts };
          })
        : undefined,
    ]);
    return { own, company };
  },
});
