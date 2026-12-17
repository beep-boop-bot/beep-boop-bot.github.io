import { ComponentChildren } from "preact"
import { Root } from "hast"
import { htmlToJsx } from "../../util/jsx"
import { QuartzComponent, QuartzComponentConstructor, QuartzComponentProps } from "../types"
import { FullSlug } from "../../util/path"
import {
  countriesOf,
  coverUrl,
  fieldsFor,
  isEmpty,
  mapLink,
  sourceName,
  yearLine,
} from "../../util/mediadb"
import { flagEmoji } from "../../util/countries"
import style from "../styles/mediaEntry.scss"
// @ts-ignore
import coverScript from "../scripts/mediaCover.inline"

const CREDIT = /^\[(Written by|Source:)[^\]]*\]$/i

const MediaEntry: QuartzComponent = ({ fileData, tree }: QuartzComponentProps) => {
  const fm = (fileData.frontmatter ?? {}) as Record<string, unknown>
  const title = String(fm.title ?? "")
  const englishTitle = isEmpty(fm.englishTitle) ? undefined : String(fm.englishTitle)
  const slug = fileData.slug! as FullSlug
  const image = coverUrl(fileData, slug)
  // names that aren't in the country table are still shown, just without a map link
  const { known: countries, unknown: unknownCountries } = countriesOf(fm)
  const url = isEmpty(fm.url) ? undefined : String(fm.url)
  const source = sourceName(fm.dataSource)
  const plot = isEmpty(fm.plot)
    ? []
    : String(fm.plot)
        .split(/\n\s*\n/)
        .map((p) => p.trim())
        .filter((p) => p.length > 0)
  const fields = fieldsFor(fm)
  const hasBody = (tree as Root).children.length > 0
  const classes: string[] = fileData.frontmatter?.cssclasses ?? []

  return (
    <article class={["popover-hint", "media-entry", ...classes].join(" ")}>
      <div class="media-entry-header">
        <div class="media-entry-cover">
          {image ? (
            <img
              src={image}
              alt={`Cover of ${title}`}
              loading="lazy"
              referrerpolicy="no-referrer"
            />
          ) : (
            <div class="media-cover-placeholder" aria-hidden="true" />
          )}
        </div>
        <div class="media-entry-info">
          {englishTitle && englishTitle !== title && (
            <p class="media-entry-subtitle">{englishTitle}</p>
          )}
          {yearLine(fm) && <p class="media-entry-year">{yearLine(fm)}</p>}
          {(fields.length > 0 || countries.length > 0 || unknownCountries.length > 0) && (
            <dl class="media-entry-fields">
              {(countries.length > 0 || unknownCountries.length > 0) && (
                <>
                  <dt>
                    {countries.length + unknownCountries.length > 1 ? "Countries" : "Country"}
                  </dt>
                  <dd class="media-entry-countries">
                    {countries.map((c) => (
                      <a href={mapLink(slug, c.iso)} class="internal" data-no-popover="true">
                        {flagEmoji(c.a2)} {c.name}
                      </a>
                    ))}
                    {unknownCountries.map((n) => (
                      <span>{n}</span>
                    ))}
                  </dd>
                </>
              )}
              {fields.map(([label, value]) => (
                <>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </>
              ))}
            </dl>
          )}
          {url && (
            <a class="external media-entry-source" href={url} target="_blank" rel="noopener">
              View on {source}
            </a>
          )}
        </div>
      </div>
      {plot.length > 0 && (
        <section class="media-entry-plot">
          {plot.map((p) => (
            <p class={CREDIT.test(p) ? "media-entry-credit" : undefined}>{p}</p>
          ))}
        </section>
      )}
      {hasBody && (
        <section class="media-entry-notes">
          {htmlToJsx(fileData.filePath!, tree) as ComponentChildren}
        </section>
      )}
    </article>
  )
}

MediaEntry.css = style
MediaEntry.afterDOMLoaded = coverScript

export default (() => MediaEntry) satisfies QuartzComponentConstructor
