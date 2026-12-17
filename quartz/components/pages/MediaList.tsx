import { ComponentChildren } from "preact"
import { Root } from "hast"
import { htmlToJsx } from "../../util/jsx"
import { FullSlug, resolveRelative } from "../../util/path"
import { QuartzPluginData } from "../../plugins/vfile"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"
import { concatenateResources } from "../../util/resources"
import { MediaMap } from "../MediaMap"
import mapStyle from "../styles/mediaMap.scss"
// @ts-ignore
import mapScript from "../scripts/mediaMap.inline"
// @ts-ignore
import coverScript from "../scripts/mediaCover.inline"
import {
  MEDIADB_FOLDER,
  categoryLabel,
  countriesOf,
  coverUrl,
  formatValue,
  isEmpty,
  isMediaEntry,
  listSlug,
  mediaCategory,
  titleSortKey,
} from "../../util/mediadb"
import style from "../styles/mediaList.scss"

type Card = {
  href: string
  title: string
  subtitle?: string
  image?: string
}

const byTitle = (a: QuartzPluginData, b: QuartzPluginData) =>
  titleSortKey(a.frontmatter?.title ?? "").localeCompare(
    titleSortKey(b.frontmatter?.title ?? ""),
    undefined,
    {
      sensitivity: "base",
      numeric: true,
    },
  )

const MediaList: QuartzComponent = ({ fileData, allFiles, tree }: QuartzComponentProps) => {
  const slug = fileData.slug! as FullSlug
  const parts = slug.split("/")
  const category = parts.length === 3 ? parts[1] : undefined
  const entries = allFiles.filter((f) => f.slug && isMediaEntry(f.slug))

  let cards: Card[]
  if (category) {
    cards = entries
      .filter((f) => mediaCategory(f.slug!) === category)
      .sort(byTitle)
      .map((f) => {
        const fm = (f.frontmatter ?? {}) as Record<string, unknown>
        return {
          href: resolveRelative(slug, f.slug!),
          title: f.frontmatter?.title ?? "",
          subtitle: !isEmpty(fm.year)
            ? String(fm.year)
            : formatValue(countriesOf(fm).known.map((c) => c.name)) || undefined,
          image: coverUrl(f, slug),
        }
      })
  } else {
    // mediadb/index: one card per category, using the first entry's cover
    const groups = new Map<string, QuartzPluginData[]>()
    for (const f of entries) {
      const cat = mediaCategory(f.slug!)!
      groups.set(cat, [...(groups.get(cat) ?? []), f])
    }
    cards = [...groups.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([cat, files]) => {
        const cover = files
          .sort(byTitle)
          .map((f) => coverUrl(f, slug))
          .find((img) => img !== undefined)
        return {
          href: resolveRelative(slug, listSlug(cat)),
          title: categoryLabel(cat),
          subtitle: `${files.length} ${files.length === 1 ? "entry" : "entries"}`,
          image: cover ? String(cover) : undefined,
        }
      })
  }

  const intro =
    (tree as Root).children.length > 0
      ? (htmlToJsx(fileData.filePath!, tree) as ComponentChildren)
      : undefined

  return (
    <div class="popover-hint">
      {intro && <article>{intro}</article>}
      {!category && <MediaMap slug={slug} allFiles={allFiles} />}
      <ul class={`media-grid media-grid-${category ?? MEDIADB_FOLDER}`}>
        {cards.map((card) => (
          <li class="media-card">
            <a href={card.href} class="internal" data-no-popover="true">
              <div class="media-card-cover">
                {card.image ? (
                  <img src={card.image} alt="" loading="lazy" referrerpolicy="no-referrer" />
                ) : (
                  <div class="media-cover-placeholder" aria-hidden="true" />
                )}
              </div>
              <span class="media-card-title">{card.title}</span>
              {card.subtitle && <span class="media-card-subtitle">{card.subtitle}</span>}
            </a>
          </li>
        ))}
      </ul>
    </div>
  )
}

MediaList.css = concatenateResources(style, mapStyle)
MediaList.afterDOMLoaded = concatenateResources(mapScript, coverScript)

export default (() => MediaList) satisfies QuartzComponentConstructor
