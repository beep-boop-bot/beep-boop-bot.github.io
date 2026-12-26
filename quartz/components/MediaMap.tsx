import { GeoPath, geoEqualEarth, geoPath } from "d3-geo"
import { feature } from "topojson-client"
import { presimplify, simplify } from "topojson-simplify"
import type { Topology, GeometryCollection } from "topojson-specification"
import type { Feature, FeatureCollection, Geometry } from "geojson"
import { styleText } from "util"
import { createRequire } from "module"
import { FullSlug, resolveRelative } from "../util/path"
import { QuartzPluginData } from "../plugins/vfile"
import {
  categoryLabel,
  countriesOf,
  entryDateRange,
  isMediaEntry,
  mediaCategory,
} from "../util/mediadb"
import { COUNTRIES_BY_ISO, isCountedCountry } from "../util/countries"

const WIDTH = 960
/** Margin so edge markers (e.g. Tuvalu at 179°E) and strokes aren't clipped */
const PAD = 8
/** Features smaller than this (projected px²) also get a hoverable dot */
const MICROSTATE_AREA = 6
/**
 * topojson-simplify planar weight threshold (degrees²). 0.03 cuts the 50m paths from ~1 MB
 * to ~200 KB with no visible loss at 960px wide and no countries dropped.
 */
const SIMPLIFY_WEIGHT = 0.03

/** world-atlas features without an ISO id, mapped to the id they're grouped under */
const UNNAMED_IDS: Record<string, string> = {
  Kosovo: "XKX",
  Somaliland: "706",
  "N. Cyprus": "196",
  "Indian Ocean Ter.": "036",
}
/** Countries missing from the 50m atlas entirely: [lon, lat] for a dot */
const MISSING_MARKERS: Record<string, [number, number]> = {
  "798": [179.2, -8.5], // Tuvalu
}
const ANTARCTICA = "010"

type Shape = { iso?: string; name: string; d?: string; marker?: [number, number] }
type MapGeometry = { shapes: Shape[]; height: number }

// node_modules stays external in Quartz's bundle, so load the JSON with require
const world: unknown = createRequire(import.meta.url)("world-atlas/countries-50m.json")

let cached: MapGeometry | undefined
function mapGeometry(): MapGeometry {
  if (cached) return cached
  let topo = world as unknown as Topology<{ countries: GeometryCollection<{ name: string }> }>
  if (SIMPLIFY_WEIGHT > 0)
    topo = simplify(
      presimplify(topo as unknown as Parameters<typeof presimplify>[0]),
      SIMPLIFY_WEIGHT,
    ) as unknown as typeof topo

  const all = feature(topo, topo.objects.countries) as FeatureCollection<Geometry, { name: string }>
  const features = all.features.filter((f) => f.id !== ANTARCTICA)
  const collection: FeatureCollection<Geometry, { name: string }> = { ...all, features }

  const projection = geoEqualEarth().fitWidth(WIDTH - 2 * PAD, collection)
  // d3-geo >= 3.1 supports digits(); @types/d3-geo doesn't declare it yet
  const path = (geoPath(projection) as GeoPath & { digits(n: number): GeoPath }).digits(1)
  const [[, y0], [, y1]] = path.bounds(collection)
  const [tx, ty] = projection.translate()
  projection.translate([tx + PAD, ty - y0 + PAD])
  const height = Math.ceil(y1 - y0 + 2 * PAD)

  const shapes: Shape[] = features.map((f: Feature<Geometry, { name: string }>) => {
    const atlasName = f.properties.name
    const iso = f.id !== undefined ? String(f.id) : UNNAMED_IDS[atlasName]
    const name = (iso && COUNTRIES_BY_ISO.get(iso)?.name) || atlasName
    const d = path(f) ?? undefined
    const marker =
      path.area(f) < MICROSTATE_AREA
        ? (path.centroid(f).map((n: number) => +n.toFixed(1)) as [number, number])
        : undefined
    return { iso, name, d, marker }
  })

  for (const [iso, lonLat] of Object.entries(MISSING_MARKERS)) {
    const p = projection(lonLat)
    if (p) {
      shapes.push({
        iso,
        name: COUNTRIES_BY_ISO.get(iso)?.name ?? iso,
        marker: [+p[0].toFixed(1), +p[1].toFixed(1)],
      })
    }
  }

  cached = { shapes, height }
  return cached
}

/**
 * t: title, h: href, c: category; d0/d1: inclusive ISO date span for the date filter;
 * x: exempt from the date filter (series/manga)
 */
export type MapEntry = { t: string; h: string; c: string; d0?: string; d1?: string; x?: 1 }
export type MapData = {
  categories: { key: string; label: string }[]
  /** earliest and latest dated entry, for the date inputs' bounds */
  dates?: [string, string]
  /** labels of categories that are never date-filtered */
  exempt: string[]
  countries: Record<string, { name: string; a2: string; entries: MapEntry[] }>
}

const warned = new Set<string>()

function mapData(slug: FullSlug, allFiles: QuartzPluginData[]): MapData {
  const entries = allFiles.filter((f) => f.slug && isMediaEntry(f.slug))
  const categoryKeys = [...new Set(entries.map((f) => mediaCategory(f.slug!)!))]
  const categories = categoryKeys
    .map((key) => ({ key, label: categoryLabel(key) }))
    .sort((a, b) => a.label.localeCompare(b.label))

  const countries: MapData["countries"] = {}
  let minDate: string | undefined
  let maxDate: string | undefined
  for (const f of entries) {
    const { known, unknown } = countriesOf((f.frontmatter ?? {}) as Record<string, unknown>)
    const raw = f.frontmatter?.country
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      // e.g. `country: {{VALUE:…}}` unquoted in a template parses as a YAML mapping
      const key = `${f.filePath}:<mapping>`
      if (!warned.has(key)) {
        warned.add(key)
        console.log(
          styleText(
            "yellow",
            `\nWarning: "country" in ${f.filePath} isn't a name; it looks like an unfilled QuickAdd {{VALUE:…}} placeholder`,
          ),
        )
      }
    }
    for (const name of unknown) {
      const key = `${f.filePath}:${name}`
      if (warned.has(key)) continue
      warned.add(key)
      console.log(
        styleText(
          "yellow",
          `\nWarning: unknown country "${name}" in ${f.filePath}; add it or an alias to quartz/util/countries.ts`,
        ),
      )
    }
    const category = mediaCategory(f.slug!)!
    const span = entryDateRange(category, (f.frontmatter ?? {}) as Record<string, unknown>)
    const entry: MapEntry = {
      t: f.frontmatter?.title ?? "",
      h: resolveRelative(slug, f.slug!),
      c: category,
    }
    if (span === "exempt") entry.x = 1
    else if (span) {
      ;[entry.d0, entry.d1] = span
      if (!minDate || span[0] < minDate) minDate = span[0]
      if (!maxDate || span[1] > maxDate) maxDate = span[1]
    }
    for (const c of known) {
      countries[c.iso] ??= { name: c.name, a2: c.a2, entries: [] }
      countries[c.iso].entries.push(entry)
    }
  }
  for (const c of Object.values(countries)) {
    c.entries.sort((a, b) => a.c.localeCompare(b.c) || a.t.localeCompare(b.t))
  }
  const exempt = categories
    .filter((c) => entryDateRange(c.key, {}) === "exempt")
    .map((c) => c.label)
  return {
    categories,
    countries,
    dates: minDate && maxDate ? [minDate, maxDate] : undefined,
    exempt,
  }
}

/** Shading step for the default (unfiltered) view */
export function level(count: number): number {
  return count === 0 ? 0 : count === 1 ? 1 : count <= 3 ? 2 : count <= 9 ? 3 : 4
}

const STATES = [
  ["any", "Any"],
  ["has", "Has"],
  ["lacks", "Lacks"],
] as const

export function MediaMap({ slug, allFiles }: { slug: FullSlug; allFiles: QuartzPluginData[] }) {
  const { shapes, height } = mapGeometry()
  const data = mapData(slug, allFiles)

  const shapeProps = (s: Shape) => {
    const count = s.iso ? (data.countries[s.iso]?.entries.length ?? 0) : 0
    const lvl = level(count)
    return {
      "data-iso": s.iso,
      "data-name": s.name,
      "data-counted": s.iso && isCountedCountry(s.iso) ? "" : undefined,
      class: `country${lvl ? ` lvl-${lvl}` : ""}${s.iso ? "" : " inert"}`,
      ...(count > 0
        ? { tabindex: 0, role: "button" as const, "aria-label": `${s.name}: ${count}` }
        : {}),
    }
  }

  const json = JSON.stringify(data).replace(/</g, "\\u003c")

  // initial status (no filters); the client script keeps it updated
  const counted = new Set(shapes.flatMap((s) => (s.iso && isCountedCountry(s.iso) ? [s.iso] : [])))
  const withEntries = [...counted].filter((iso) => data.countries[iso]).length

  return (
    <section class="media-map" aria-label="Media by country">
      <div class="media-map-filters">
        {data.categories.map((cat) => (
          <div class="media-map-filter">
            <span class="media-map-filter-label">{cat.label}</span>
            <div class="media-map-seg" role="group" aria-label={`${cat.label} filter`}>
              {STATES.map(([state, label]) => (
                <button
                  type="button"
                  data-cat={cat.key}
                  data-state={state}
                  aria-pressed={state === "any" ? "true" : "false"}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        ))}
        <div class="media-map-filter media-map-dates">
          <span class="media-map-filter-label">Dates</span>
          <input
            type="text"
            class="media-map-range"
            aria-label="Date range"
            placeholder="Any time"
            readonly
            data-min={data.dates?.[0]}
            data-max={data.dates?.[1]}
          />
          <button
            type="button"
            class="media-map-range-clear"
            data-preset="dates"
            aria-label="Clear date range"
            hidden
          >
            ×
          </button>
        </div>
        <div class="media-map-actions">
          <button type="button" data-preset="none">
            No entries
          </button>
          <button type="button" data-preset="clear">
            Clear filters
          </button>
        </div>
      </div>
      <p class="media-map-status" aria-live="polite">
        <strong>{withEntries}</strong> of {counted.size} countries have entries
      </p>
      <div class="media-map-canvas">
        <svg
          viewBox={`0 0 ${WIDTH} ${height}`}
          role="img"
          aria-label="World map of media entries by country"
        >
          <g class="media-map-countries">
            {shapes
              .filter((s) => s.d)
              .map((s) => (
                <path d={s.d} {...shapeProps(s)} />
              ))}
          </g>
          <g class="media-map-markers">
            {shapes
              .filter((s) => s.marker && s.iso)
              .map((s) => (
                <circle cx={s.marker![0]} cy={s.marker![1]} r={2.5} {...shapeProps(s)} />
              ))}
          </g>
        </svg>
        <div class="media-map-tooltip" hidden></div>
      </div>
      <aside class="media-map-panel">
        <p class="media-map-hint">Hover over a country to preview its entries; click to pin.</p>
      </aside>
      <script
        type="application/json"
        class="media-map-data"
        dangerouslySetInnerHTML={{ __html: json }}
      />
    </section>
  )
}
