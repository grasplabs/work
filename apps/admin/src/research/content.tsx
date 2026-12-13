/**
 * What the public Research site shows: experiments, papers, studies and
 * more, each written as plain text and published or hidden here. The
 * voice interview is the one experiment the site runs itself; its slug
 * and kind stay fixed. Nothing is deleted: unpublish to hide.
 */
import { researchContentSchema } from "@grasp-os/shared/interview-lab";
import type { ResearchContent } from "@grasp-os/shared/interview-lab";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { NumberField } from "@grasp-os/ui/components/number-field";
import { Switch } from "@grasp-os/ui/components/switch";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { Icon, PencilIcon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { EmptyPart, PagePart } from "../admin/page-part.tsx";
import { plural } from "../admin/words.ts";
import type { Loaded, ResearchData } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage } from "./page.tsx";
import { contentKinds, contentPath, interviewSlug, textOf } from "./words.ts";

const styles = stylex.create({
  form: { display: "grid", gap: space["5"] },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["4"],
  },
  badges: { display: "flex", flexWrap: "wrap", gap: space["1"] },
});

const kinds = researchContentSchema.shape.kind.options;
const blank: ResearchContent = {
  slug: "",
  kind: "paper",
  title: "",
  description: "",
  body: "",
  url: "",
  minutes: 0,
  featured: false,
  published: false,
};

// What opens the editor: drawn by the dialog's trigger as its own button.
const editorTrigger = (content: ResearchContent | undefined) =>
  content === undefined ? (
    <Button>
      <Icon icon={PlusIcon} />
      New content
    </Button>
  ) : (
    <Button aria-label={`Edit ${content.title}`} size="sm" variant="ghost">
      <Icon icon={PencilIcon} />
      Edit
    </Button>
  );

const ContentEditor = ({
  content,
  taken,
  saved,
}: {
  /** What to edit; none for new content. */
  content?: ResearchContent;
  /** Slugs already in use. */
  taken: string[];
  saved: () => void;
}) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const initial = content ?? blank;
  const [featured, setFeatured] = useState(initial.featured);
  const [published, setPublished] = useState(initial.published);
  const [kind, setKind] = useState(initial.kind);
  const [slug, setSlug] = useState(initial.slug);
  const fixed = initial.slug === interviewSlug;
  const change = (next: boolean) => {
    if (!busy) {
      if (next) {
        setFeatured(initial.featured);
        setPublished(initial.published);
        setKind(initial.kind);
        setSlug(initial.slug);
      }
      setOpen(next);
      setError(null);
    }
  };
  const save = async (form: FormData) => {
    const fields = Object.fromEntries(form);
    const next = researchContentSchema.safeParse({
      slug,
      kind,
      title: textOf(fields.title),
      description: textOf(fields.description),
      body: textOf(fields.body),
      url: textOf(fields.url),
      minutes: Number(fields.minutes),
      featured,
      published,
    });
    if (!next.success) {
      setError(
        "Enter a title, a short description and a slug of lowercase letters, numbers and hyphens. A link must start with https://."
      );
      return;
    }
    if (content === undefined && taken.includes(next.data.slug)) {
      setError("That slug is already in use. Choose another.");
      return;
    }
    setError(null);
    setBusy(true);
    const result = await requestLab({
      action: "saveContent",
      content: next.data,
      expected: content ?? null,
    });
    setBusy(false);
    if (result.type === "error") {
      setError(result.message);
      return;
    }
    setOpen(false);
    saved();
  };
  return (
    <Dialog open={open} dismissible={!busy} onOpenChange={change}>
      <DialogTrigger asChild>{editorTrigger(content)}</DialogTrigger>
      <DialogContent showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {content === undefined ? "New content" : `Edit ${content.title}`}
          </DialogTitle>
          <DialogDescription>
            Shown as plain text on the public Research site once published.
          </DialogDescription>
        </DialogHeader>
        <form
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) {
              void save(new FormData(event.currentTarget));
            }
          }}
        >
          <DialogBody>
            <div {...stylex.props(styles.form)}>
              <Field>
                <FieldLabel>Title</FieldLabel>
                <Input name="title" required defaultValue={initial.title} />
              </Field>
              <div {...stylex.props(styles.pair)}>
                <Field>
                  <FieldLabel>Kind</FieldLabel>
                  <NativeSelect
                    name="kind"
                    value={kind}
                    disabled={fixed}
                    onChange={(event) => {
                      setKind(
                        kinds.find((option) => option === event.target.value) ??
                          kind
                      );
                    }}
                  >
                    {kinds.map((option) => (
                      <NativeSelectOption key={option} value={option}>
                        {contentKinds[option].label}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </Field>
                <Field>
                  <FieldLabel>Slug</FieldLabel>
                  <Input
                    name="slug"
                    value={slug}
                    required
                    readOnly={content !== undefined}
                    onChange={(event) => {
                      setSlug(event.target.value);
                    }}
                  />
                </Field>
              </div>
              <FieldDescription>
                {`Address on the site: ${contentPath({ kind, slug: slug || "…" })}${content === undefined ? ". The slug can’t change later." : ""}`}
              </FieldDescription>
              <Field>
                <FieldLabel>Short description</FieldLabel>
                <Textarea
                  name="description"
                  required
                  rows={2}
                  defaultValue={initial.description}
                />
              </Field>
              <Field>
                <FieldLabel>Body</FieldLabel>
                <Textarea name="body" rows={8} defaultValue={initial.body} />
                <FieldDescription>
                  Plain text. Leave a blank line between paragraphs.
                </FieldDescription>
              </Field>
              <div {...stylex.props(styles.pair)}>
                <Field>
                  <FieldLabel>External link (optional)</FieldLabel>
                  <Input
                    name="url"
                    type="url"
                    placeholder="https://"
                    defaultValue={initial.url}
                  />
                </Field>
                <Field>
                  <FieldLabel>Minutes to take part or read</FieldLabel>
                  <NumberField
                    name="minutes"
                    min={0}
                    defaultValue={initial.minutes}
                  />
                </Field>
              </div>
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel>Published</FieldLabel>
                  <FieldDescription>
                    Visible on the public site. Turn off to hide it.
                  </FieldDescription>
                </FieldContent>
                <Switch
                  checked={published}
                  onCheckedChange={(next) => {
                    setPublished(next);
                  }}
                />
              </Field>
              <Field orientation="horizontal">
                <FieldContent>
                  <FieldLabel>Featured</FieldLabel>
                  <FieldDescription>
                    Shown first on the site’s front page.
                  </FieldDescription>
                </FieldContent>
                <Switch
                  checked={featured}
                  onCheckedChange={(next) => {
                    setFeatured(next);
                  }}
                />
              </Field>
              {error === null ? null : (
                <Alert variant="destructive">
                  <AlertTitle>{error}</AlertTitle>
                </Alert>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => {
                change(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

const ContentList = ({
  data,
  refresh,
}: {
  data: ResearchData;
  refresh: () => void;
}) => {
  const taken = data.content.map(({ slug }) => slug);
  const items = data.content.toSorted(
    (a, b) =>
      Number(b.published) - Number(a.published) ||
      Number(b.featured) - Number(a.featured) ||
      a.title.localeCompare(b.title)
  );
  const live = items.filter(({ published }) => published).length;
  return (
    <ResearchPage
      title="Research"
      description="What the public Research site shows. Write in plain text; unpublish anything to hide it."
      paused={data.settings.paused}
      action={<ContentEditor taken={taken} saved={refresh} />}
    >
      <PagePart
        title="Content"
        description={`${live} of ${items.length} published`}
      >
        {items.length === 0 ? (
          <EmptyPart>Nothing written yet.</EmptyPart>
        ) : (
          <ItemGroup separated>
            {items.map((content) => (
              <Item key={content.slug}>
                <ItemContent>
                  <ItemTitle>{content.title}</ItemTitle>
                  <ItemDescription>
                    {[
                      contentKinds[content.kind].label,
                      contentPath(content),
                      content.minutes > 0
                        ? `${content.minutes} ${plural(content.minutes, "minute", "minutes")}`
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span {...stylex.props(styles.badges)}>
                    {content.featured ? (
                      <Badge variant="info">Featured</Badge>
                    ) : null}
                    <Badge
                      dot
                      variant={content.published ? "success" : "default"}
                    >
                      {content.published ? "Published" : "Hidden"}
                    </Badge>
                  </span>
                  <ContentEditor
                    content={content}
                    taken={taken}
                    saved={refresh}
                  />
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
        )}
      </PagePart>
    </ResearchPage>
  );
};

export const Content = ({ loaded }: { loaded: Loaded }) => (
  <ResearchLoad loaded={loaded} title="Research">
    {(data, refresh) => <ContentList data={data} refresh={refresh} />}
  </ResearchLoad>
);
