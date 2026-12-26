import { FullSlug, joinSegments, pathToRoot } from "./path"
import { Country, lookupCountry } from "./countries"

/** Content folder that holds Obsidian Media DB plugin notes */
export const MEDIADB_FOLDER = "mediadb"

export const CATEGORY_LABELS: Record<string, string> = {
  books: "Books",
  music: "Music",
  food: "Food",
  manga: "Manga",
  movies: "Movies",
  series: "Series",
}

export function categoryLabel(category: string): string {
  return CATEGORY_LABELS[category] ?? category.charAt(0).toUpperCase() + category.slice(1)
}

/** Any page under mediadb/, including folder index pages */
export function isMediaSlug(slug: string): boolean {
  return slug === MEDIADB_FOLDER || slug.startsWith(MEDIADB_FOLDER + "/")
}

/** A single Media DB entry: mediadb/<category>/<file>, not a folder index */
export function isMediaEntry(slug: string): boolean {
  const parts = slug.split("/")
  return parts.length === 3 && parts[0] === MEDIADB_FOLDER && parts[2] !== "index"
}

/** Category (subfolder name) of an entry slug, e.g. "movies" */
export function mediaCategory(slug: string): string | undefined {
  const parts = slug.split("/")
  return parts[0] === MEDIADB_FOLDER && parts.length >= 3 ? parts[1] : undefined
}

export function listSlug(category?: string): FullSlug {
  return (category ? `${MEDIADB_FOLDER}/${category}/index` : `${MEDIADB_FOLDER}/index`) as FullSlug
}

const SOURCE_NAMES: Record<string, string> = {
  MALAPI: "MyAnimeList",
  "MALAPI Manga": "MyAnimeList",
  OMDbAPI: "IMDb",
  OpenLibraryAPI: "Open Library",
  "MusicBrainz API": "MusicBrainz",
}

export function sourceName(dataSource: unknown): string {
  const ds = String(dataSource ?? "")
  return SOURCE_NAMES[ds] ?? (ds || "source")
}

/** Sort key that ignores leading punctuation, e.g. "[Oshi no Ko]" sorts under O */
export function titleSortKey(title: string): string {
  return title.replace(/^[^\p{L}\p{N}]+/u, "")
}

const EMPTY_STRINGS = new Set(["", "unknown", "n/a", "null"])

/** Media DB fills missing data with placeholders; treat those as absent */
export function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null || value === false || value === 0) return true
  if (typeof value === "string") return EMPTY_STRINGS.has(value.trim().toLowerCase())
  if (Array.isArray(value)) return value.every(isEmpty)
  return false
}

export function formatValue(value: unknown): string {
  if (Array.isArray(value)) return value.filter((v) => !isEmpty(v)).join(", ")
  return String(value)
}

type Frontmatter = Record<string, unknown>

export interface FieldSpec {
  label: string
  /** Returns the display string, or undefined to hide the field */
  get: (fm: Frontmatter) => string | undefined
}

const field = (key: string, label: string): FieldSpec => ({
  label,
  get: (fm) => (isEmpty(fm[key]) ? undefined : formatValue(fm[key])),
})

const firstOf = (keys: string[], label: string): FieldSpec => ({
  label,
  get: (fm) => {
    const key = keys.find((k) => !isEmpty(fm[k]))
    return key ? formatValue(fm[key]) : undefined
  },
})

const range = (from: string, to: string, label: string): FieldSpec => ({
  label,
  get: (fm) => {
    const a = isEmpty(fm[from]) ? undefined : formatValue(fm[from])
    const b = isEmpty(fm[to]) ? undefined : formatValue(fm[to])
    if (a && b) return a === b ? a : `${a} – ${b}`
    return a ?? b
  },
})

const rating = (key: string, label: string): FieldSpec => ({
  label,
  get: (fm) => (isEmpty(fm[key]) ? undefined : `${formatValue(fm[key])} / 10`),
})

const COMMON_TAIL: FieldSpec[] = [
  rating("onlineRating", "Online rating"),
  rating("personalRating", "My rating"),
  {
    label: "Status",
    get: (fm) => (fm.read === true ? "Read" : fm.watched === true ? "Watched" : undefined),
  },
  firstOf(["lastRead", "lastWatched"], "Last seen"),
]

export const FIELD_SPECS: Record<string, FieldSpec[]> = {
  musicRelease: [
    field("artists", "Artists"),
    field("genres", "Genres"),
    field("language", "Language"),
    field("first_listened", "First listened"),
    rating("personalRating", "My rating"),
  ],
  food: [
    field("food_type", "Type"),
    field("peoples", "Peoples"),
    field("subnational_division", "Region"),
    field("first_eaten", "First eaten"),
    field("first_where", "Where"),
    rating("personalRating", "My rating"),
  ],
  book: [
    field("author", "Author"),
    field("pages", "Pages"),
    firstOf(["isbn13", "isbn"], "ISBN"),
    ...COMMON_TAIL,
  ],
  manga: [
    field("authors", "Authors"),
    field("genres", "Genres"),
    field("chapters", "Chapters"),
    field("volumes", "Volumes"),
    field("status", "Publication"),
    range("publishedFrom", "publishedTo", "Published"),
    ...COMMON_TAIL,
  ],
  movie: [
    field("director", "Director"),
    field("writer", "Writer"),
    field("actors", "Cast"),
    field("genres", "Genres"),
    field("duration", "Runtime"),
    field("premiere", "Premiere"),
    field("studio", "Studio"),
    ...COMMON_TAIL,
  ],
  series: [
    field("studio", "Studio"),
    field("writer", "Writer"),
    field("genres", "Genres"),
    field("episodes", "Episodes"),
    field("duration", "Duration"),
    range("airedFrom", "airedTo", "Aired"),
    field("streamingServices", "Streaming"),
    ...COMMON_TAIL,
  ],
}

/** Types whose `subType` (e.g. "Single", "Album") is shown unlabelled beside the year */
const SHOWN_SUBTYPES = new Set(["musicRelease"])

/** Year line for the entry header, e.g. "Single · 2025" */
export function yearLine(fm: Frontmatter): string | undefined {
  const parts = [
    SHOWN_SUBTYPES.has(String(fm.type)) && !isEmpty(fm.subType) ? String(fm.subType) : undefined,
    isEmpty(fm.year) ? undefined : String(fm.year),
  ].filter((p): p is string => p !== undefined)
  return parts.length ? parts.join(" · ") : undefined
}

export function fieldsFor(fm: Frontmatter): [string, string][] {
  const specs = FIELD_SPECS[String(fm.type ?? fm.media_type)] ?? COMMON_TAIL
  return specs.flatMap((spec) => {
    const v = spec.get(fm)
    return v ? [[spec.label, v] as [string, string]] : []
  })
}

/**
 * Frontmatter key holding the date each category is filtered on in the map, or "exempt"
 * for categories that are never date-filtered (MAL exports have too few finish dates).
 */
export const DATE_FIELDS: Record<string, string | "exempt"> = {
  food: "first_eaten",
  books: "lastRead",
  movies: "lastWatched",
  music: "first_listened",
  series: "exempt",
  manga: "exempt",
}

const pad = (n: number | string) => String(n).padStart(2, "0")

/**
 * Normalize a date-ish value to an inclusive [start, end] range of ISO dates.
 * Accepts YYYY-MM-DD, YYYY/MM/DD, MM/DD/YYYY (with or without a time part), and a bare
 * year, which spans the whole year.
 */
export function dateRange(value: unknown): [string, string] | undefined {
  if (isEmpty(value)) return undefined
  const s = String(value).trim()
  let m = /^(\d{4})$/.exec(s)
  if (m) return [`${m[1]}-01-01`, `${m[1]}-12-31`]
  m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T\s])/.exec(s)
  if (m) {
    const d = `${m[1]}-${pad(m[2])}-${pad(m[3])}`
    return [d, d]
  }
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s)
  if (m) {
    const d = `${m[3]}-${pad(m[1])}-${pad(m[2])}`
    return [d, d]
  }
  return undefined
}

/** Date span used by the map's date filter: a range, "exempt", or undefined (undated) */
export function entryDateRange(
  category: string,
  fm: Frontmatter,
): [string, string] | "exempt" | undefined {
  const key = DATE_FIELDS[category]
  if (key === "exempt") return "exempt"
  return key ? dateRange(fm[key]) : undefined
}

/** Raw `country` frontmatter values (string, comma list, or YAML list) */
export function countryNames(fm: Frontmatter): string[] {
  const raw = fm.country
  if (isEmpty(raw)) return []
  const list = Array.isArray(raw) ? raw : typeof raw === "object" ? [] : String(raw).split(/[,;]/)
  return list
    .filter((c) => typeof c === "string" || typeof c === "number")
    .map((c) => String(c).trim())
    .filter((c) => !isEmpty(c))
}

/** Countries resolved from frontmatter; unknown names are returned separately */
export function countriesOf(fm: Frontmatter): { known: Country[]; unknown: string[] } {
  const known: Country[] = []
  const unknown: string[] = []
  for (const name of countryNames(fm)) {
    const c = lookupCountry(name)
    if (!c) unknown.push(name)
    else if (!known.some((k) => k.iso === c.iso)) known.push(c)
  }
  return { known, unknown }
}

/** Link from any page to the /mediadb/ map pinned on a country */
export function mapLink(currentSlug: FullSlug, iso: string): string {
  return joinSegments(pathToRoot(currentSlug), MEDIADB_FOLDER) + "/#country=" + iso
}

/**
 * Cover image URL relative to `currentSlug`: the first image pasted in the note body
 * (set by the MediaCover transformer), else the Media DB frontmatter `image` URL.
 */
export function coverUrl(
  data: { mediaCover?: string; frontmatter?: Frontmatter },
  currentSlug: FullSlug,
): string | undefined {
  if (data.mediaCover) {
    return /^https?:\/\//.test(data.mediaCover)
      ? data.mediaCover
      : joinSegments(pathToRoot(currentSlug), data.mediaCover)
  }
  const image = data.frontmatter?.image
  return isEmpty(image) ? undefined : String(image)
}
