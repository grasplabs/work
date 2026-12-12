import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { FileDocIcon, Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { LayoutStyle } from "@grasp-os/ui/lib/utils";

import {
  CanvaLogo,
  GmailLogo,
  GoogleDocsLogo,
  GoogleLogo,
  GoogleSheetsLogo,
  HubSpotLogo,
  JiraLogo,
  LinearLogo,
  MicrosoftLogo,
  NotionLogo,
  SapLogo,
  SentryLogo,
  ZendeskLogo,
} from "../../connections/brand-logos.ts";

// A skill's mark, at the head of its row in the library and, small, in its
// workspace's tab (`SkillMark`): the tool it works in,
// when it says so, as that tool draws itself on a white tile (BrandIcon); otherwise a quiet sheet
// on a mint tile (IconTile), a document like any other. The tool is the first connection the
// skill `requires`, by the connector's id, or else the first tool its name or description names,
// as a whole word or phrase: "missing docs" is no Google Docs, "Google Docs" is.

/** A tool a skill may work in: its mark and the name its company goes by. */
interface SkillBrand {
  logo: IconData;
  name: string;
}

const microsoft: SkillBrand = { logo: MicrosoftLogo, name: "Microsoft" };
const google: SkillBrand = { logo: GoogleLogo, name: "Google" };

/**
 * The tools a skill's words may name, most particular first ("google docs" before "google"), with
 * the words that name each, lowercase. A connection the skill requires is matched by its id, the
 * first of its words.
 */
const brands: readonly (readonly [readonly string[], SkillBrand])[] = [
  [["hubspot"], { logo: HubSpotLogo, name: "HubSpot" }],
  [["gmail"], { logo: GmailLogo, name: "Gmail" }],
  [
    ["google-docs", "google docs"],
    { logo: GoogleDocsLogo, name: "Google Docs" },
  ],
  [
    ["google-sheets", "google sheets"],
    { logo: GoogleSheetsLogo, name: "Google Sheets" },
  ],
  [["google", "google drive"], google],
  [
    [
      "microsoft",
      "sharepoint",
      "outlook",
      "onedrive",
      "microsoft teams",
      "excel",
    ],
    microsoft,
  ],
  [["linear"], { logo: LinearLogo, name: "Linear" }],
  [["notion"], { logo: NotionLogo, name: "Notion" }],
  [["jira"], { logo: JiraLogo, name: "Jira" }],
  [["zendesk"], { logo: ZendeskLogo, name: "Zendesk" }],
  [["sentry"], { logo: SentryLogo, name: "Sentry" }],
  [["sap"], { logo: SapLogo, name: "SAP" }],
  [["canva"], { logo: CanvaLogo, name: "Canva" }],
];

/** Whether `words` holds `term` as a whole word or phrase. */
const names = (words: string, term: string): boolean =>
  ` ${words} `.includes(` ${term} `);

/**
 * The tool a skill works in: the first connection it requires that has a mark, or else the first
 * tool its words name; none when neither does.
 */
export const skillBrandOf = ({
  name,
  description,
  connections = [],
}: {
  name: string;
  description?: string | null | undefined;
  connections?: readonly string[] | undefined;
}): SkillBrand | undefined => {
  for (const connection of connections) {
    const id = connection.toLocaleLowerCase();
    const found = brands.find(([terms]) => terms.includes(id));
    if (found !== undefined) {
      return found[1];
    }
  }
  // Words only, each apart: "check-sharepoint" and "SharePoint's" both name SharePoint.
  const words = `${name} ${description ?? ""}`
    .toLocaleLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return brands.find(([terms]) =>
    terms.some((term) => names(words, term))
  )?.[1];
};

/** A skill's mark: the tool it works in on a white tile, or a quiet sheet on a mint one. 40px. */
export const SkillTile = ({
  name,
  description,
  connections,
  style,
}: {
  /** The skill's name. */
  name: string;
  /** When Grasp uses it. */
  description?: string | null | undefined;
  /** The connections it requires, by the connector's id, once its text is read. */
  connections?: readonly string[] | undefined;
  /** Layout only. */
  style?: LayoutStyle;
}) => {
  const brand = skillBrandOf({ name, description, connections });
  return brand === undefined ? (
    <IconTile icon={FileDocIcon} style={style} variant="tinted" />
  ) : (
    // The skill's title stands beside it: the mark is decoration.
    <BrandIcon decorative logo={brand.logo} name={brand.name} style={style} />
  );
};

/** A skill's mark at a word's size, in its workspace's tab: the tool it works in, or a quiet sheet. */
export const SkillMark = ({
  name,
  description,
  connections,
}: {
  name: string;
  description?: string | null | undefined;
  connections?: readonly string[] | undefined;
}) => {
  const brand = skillBrandOf({ name, description, connections });
  return brand === undefined ? (
    <Icon icon={FileDocIcon} />
  ) : (
    <BrandIcon
      decorative
      logo={brand.logo}
      name={brand.name}
      size="xs"
      tile={false}
    />
  );
};
