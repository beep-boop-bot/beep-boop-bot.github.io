import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "./types"
import { FullSlug, resolveRelative } from "../util/path"
import { categoryLabel, isMediaEntry, listSlug, mediaCategory } from "../util/mediadb"

/**
 * Back link one level up the Media DB: an entry links to its category page ("← Food"),
 * a category page links to the map on mediadb/ ("← Map"); the map page itself has none.
 */
const MediaBackLink: QuartzComponent = ({ fileData }: QuartzComponentProps) => {
  const slug = fileData.slug as FullSlug | undefined
  const category = slug && mediaCategory(slug)
  if (!slug || !category) return null
  const [target, label] = isMediaEntry(slug)
    ? [listSlug(category), categoryLabel(category)]
    : [listSlug(), "Map"]
  return (
    <nav class="media-back" aria-label={`Back to ${label}`}>
      <a href={resolveRelative(slug, target)} class="internal" data-no-popover="true">
        ← {label}
      </a>
    </nav>
  )
}

MediaBackLink.css = `
.media-back {
  margin: 1.5rem 0 -1.25rem;
  font-size: 0.9rem;
}
.media-back a.internal {
  color: var(--gray);
  background-color: transparent;
  font-weight: normal;
}
.media-back a.internal:hover {
  color: var(--secondary);
}
`

export default (() => MediaBackLink) satisfies QuartzComponentConstructor
