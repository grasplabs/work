import { defineConnector } from "@grasp-os/sdk/connector";

export default defineConnector({
  // Needs the AI Search Analytics, Pro, Peace of Mind or Enterprise plan.
  // What creates or generates content counts toward the plan's limits;
  // reading doesn't (its help article, which lists the tools): those named
  // only read.
  id: "surfer",
  name: "Surfer",
  domain: "surfer.ai",
  catalog: { category: "Marketing", tags: ["SEO", "Content"] },
  mcp: {
    url: "https://mcp.surferseo.com/mcp",
    registration: "dcr",
    paid: {
      except: [
        "content_editor__get",
        "content_editor__list",
        "content__get",
        "content_score__get",
        "outline__get",
        "permalink__list",
        "seo_guidelines__get",
        "seo_guidelines__get_terms_coverage",
        "ai_search_guidelines__get",
        "ai_search_guidelines__list_facts",
        "ai_article__get",
        "ai_article__list",
        "ai_article__get_outline",
        "auto_optimize__get",
        "ai_tracker__list",
        "ai_tracker__get",
        "ai_tracker__get_summary",
        "ai_tracker__get_time_series",
        "ai_tracker__list_prompts",
        "ai_tracker__list_sources",
        "ai_tracker__list_brands",
        "ai_tracker__get_mention_gap",
        "recommendation__list",
        "workspace__list",
        "workspace__get",
        "brand__get",
        "custom_voice__list",
        "custom_voice__get",
        "content_template__list",
        "content_template__get",
      ],
    },
  },
});
