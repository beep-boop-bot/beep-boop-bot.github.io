import { QuartzEmitterPlugin } from "../types"
import { QuartzComponentProps } from "../../components/types"
import HeaderConstructor from "../../components/Header"
import BodyConstructor from "../../components/Body"
import { pageResources, renderPage } from "../../components/renderPage"
import { ProcessedContent, QuartzPluginData, defaultProcessedContent } from "../vfile"
import { FullPageLayout } from "../../cfg"
import { FullSlug, pathToRoot } from "../../util/path"
import { sharedPageComponents } from "../../../quartz.layout"
import { ArticleTitle, MediaBackLink, MediaEntry, MediaList } from "../../components"
import { write } from "./helpers"
import { BuildCtx } from "../../util/ctx"
import { StaticResources } from "../../util/resources"
import {
  categoryLabel,
  isMediaEntry,
  isMediaSlug,
  listSlug,
  mediaCategory,
} from "../../util/mediadb"

interface MediaPageOptions {
  /** Layout for individual Media DB entries */
  entryLayout: Partial<FullPageLayout>
  /** Layout for mediadb/ and mediadb/<category>/ listing pages */
  listLayout: Partial<FullPageLayout>
}

async function renderOne(
  ctx: BuildCtx,
  [tree, file]: ProcessedContent,
  allFiles: QuartzPluginData[],
  opts: FullPageLayout,
  resources: StaticResources,
) {
  const slug = file.data.slug!
  const cfg = ctx.cfg.configuration
  const externalResources = pageResources(pathToRoot(slug), resources)
  const componentData: QuartzComponentProps = {
    ctx,
    fileData: file.data,
    externalResources,
    cfg,
    children: [],
    tree,
    allFiles,
  }
  const content = renderPage(cfg, slug, componentData, opts, externalResources)
  return write({ ctx, content, slug, ext: ".html" })
}

/** Listing pages to emit for the given categories (undefined = the mediadb/ hub) */
function listPages(
  categories: Iterable<string | undefined>,
  content: ProcessedContent[],
): ProcessedContent[] {
  const existing = new Map(content.map((c) => [c[1].data.slug!, c] as const))
  return [...new Set(categories)].map((cat) => {
    const slug = listSlug(cat)
    // a hand-written mediadb/<cat>/index.md is used as the intro if present
    return (
      existing.get(slug) ??
      defaultProcessedContent({
        slug,
        frontmatter: { title: cat ? categoryLabel(cat) : "Media", tags: [] },
      })
    )
  })
}

export const MediaPage: QuartzEmitterPlugin<Partial<MediaPageOptions>> = (userOpts) => {
  const base: Omit<FullPageLayout, "pageBody"> = {
    ...sharedPageComponents,
    // MediaBackLink renders nothing on the mediadb/ map page itself
    beforeBody: [MediaBackLink(), ArticleTitle()],
    left: [],
    right: [],
  }
  const entryOpts: FullPageLayout = { ...base, pageBody: MediaEntry(), ...userOpts?.entryLayout }
  const listOpts: FullPageLayout = { ...base, pageBody: MediaList(), ...userOpts?.listLayout }

  const Header = HeaderConstructor()
  const Body = BodyConstructor()

  return {
    name: "MediaPage",
    getQuartzComponents() {
      const components = [entryOpts, listOpts].flatMap((o) => [
        o.head,
        ...o.header,
        ...o.beforeBody,
        o.pageBody,
        ...o.afterBody,
        ...o.left,
        ...o.right,
        o.footer,
      ])
      return [Header, Body, ...new Set(components)]
    },
    async *emit(ctx, content, resources) {
      const allFiles = content.map((c) => c[1].data)
      const categories = new Set<string | undefined>([undefined])

      for (const processed of content) {
        const slug = processed[1].data.slug!
        if (!isMediaEntry(slug)) continue
        categories.add(mediaCategory(slug))
        yield renderOne(ctx, processed, allFiles, entryOpts, resources)
      }

      for (const page of listPages(categories, content)) {
        yield renderOne(ctx, page, allFiles, listOpts, resources)
      }
    },
    async *partialEmit(ctx, content, resources, changeEvents) {
      const allFiles = content.map((c) => c[1].data)
      const changed = new Set<FullSlug>()
      const categories = new Set<string | undefined>()

      for (const event of changeEvents) {
        const slug = event.file?.data.slug
        if (!slug || !isMediaSlug(slug)) continue
        changed.add(slug)
        categories.add(undefined)
        const cat = mediaCategory(slug)
        if (cat) categories.add(cat)
      }
      if (changed.size === 0) return

      for (const processed of content) {
        const slug = processed[1].data.slug!
        if (changed.has(slug) && isMediaEntry(slug)) {
          yield renderOne(ctx, processed, allFiles, entryOpts, resources)
        }
      }

      for (const page of listPages(categories, content)) {
        yield renderOne(ctx, page, allFiles, listOpts, resources)
      }
    },
  }
}
