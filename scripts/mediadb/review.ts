import type { Candidate } from "./resolve"

export type Kind = "movies" | "books"

/** Machine-readable data hidden at the end of each actionable line as %%mdb {...}%% */
export type Meta =
  | {
      t: "add"
      k: Kind
      key: string // CSV key, e.g. "lb:https://boxd.it/2bcA"
      title: string
      year?: string
      id?: string // set when there is exactly one candidate
      countries?: string[] // that candidate's countries (movies)
    }
  | { t: "cand"; id: string; countries: string[] }
  | { t: "same"; k: Kind; key: string; note: string }
  | { t: "country"; note: string }

export interface AddItem {
  kind: Kind
  key: string
  title: string
  year?: string
  authors?: string[]
  candidates: Candidate[]
  warnings: string[]
  /** Pre-filled value for `country::` */
  country: string[]
}

export interface PossibleItem {
  kind: Kind
  key: string
  label: string
  noteName: string
  notePath: string
  why: string
  /** Pre-ticked: the looked-up IMDb / Open Library id already belongs to this note */
  ticked?: boolean
}

export interface ReviewData {
  date: string
  sources: { letterboxd?: string; storygraph?: string }
  adds: AddItem[]
  possible: PossibleItem[]
  missingCountry: { noteName: string; notePath: string }[]
  notInCsv: { kind: Kind; noteName: string }[]
  stats: string[]
}

const meta = (m: Meta) => ` %%mdb ${JSON.stringify(m)}%%`
const field = (name: string, value: string) => `${name}:: ${value}`

function addLines(item: AddItem): string[] {
  const head =
    item.kind === "movies"
      ? `**${item.title}** (${item.year})`
      : `**${item.title}** — ${(item.authors ?? []).join(", ")}`
  const single = item.candidates.length === 1 ? item.candidates[0] : undefined
  const parts = [head + (single ? ` → [${single.id}](${single.url})` : "")]
  if (single && item.kind === "books") {
    parts.push(
      `OL: ${single.title}${single.author ? ` — ${single.author}` : ""}${single.year ? ` (${single.year})` : ""}`,
    )
  }
  parts.push(...item.warnings.map((w) => `⚠ ${w}`))
  if (!single) parts.push(field("id", ""))
  parts.push(field("country", item.country.join(", ")))

  const m: Meta = { t: "add", k: item.kind, key: item.key, title: item.title, year: item.year }
  if (single) {
    m.id = single.id
    if (item.kind === "movies") m.countries = single.countries
  }
  const lines = [`- [ ] ${parts.join(" · ")}${meta(m)}`]
  if (item.candidates.length > 1) {
    for (const c of item.candidates) {
      const desc = [
        `[${c.id}](${c.url}) ${c.title}${c.year ? ` (${c.year})` : ""}`,
        c.author,
        c.countries.length ? c.countries.join(", ") : undefined,
        c.unmapped.length ? `⚠ unmapped: ${c.unmapped.join(", ")}` : undefined,
      ].filter(Boolean)
      lines.push(
        `  - [${c.preferred ? "x" : " "}] ${desc.join(" · ")}${meta({ t: "cand", id: c.id, countries: c.countries })}`,
      )
    }
  }
  return lines
}

export function renderReview(d: ReviewData): string {
  const movies = d.adds.filter((a) => a.kind === "movies")
  const books = d.adds.filter((a) => a.kind === "books")
  const out: string[] = [
    `# Media DB import review — ${d.date}`,
    "",
    `Sources: ${[d.sources.letterboxd, d.sources.storygraph].filter(Boolean).join(", ")}`,
    "",
    "> [!info] How to use",
    "> - `[x]` add this entry · `[-]` ignore it in future diffs · `[ ]` decide later",
    "> - Where there are candidates underneath, tick the right one (or type an IMDb / Open Library id after `id::`).",
    "> - `country::` takes comma-separated names (as in templates/food.md). Edit it if it's wrong.",
    "> - Possible matches: tick if it's the same title as the existing note (links them; nothing is created).",
    "> - Then run `npm run media:stage`.",
    "",
    ...d.stats.map((s) => `- ${s}`),
    "",
    `## Movies to add (${movies.length})`,
    ...movies.flatMap(addLines),
    "",
    `## Books to add (${books.length})`,
    ...books.flatMap(addLines),
    "",
    `## Possible matches (${d.possible.length})`,
    "Tick = same title as the existing note. Title-only matches also appear in the lists above in case they're different; same-id matches are pre-ticked and don't.",
    ...d.possible.map(
      (p) =>
        `- [${p.ticked ? "x" : " "}] ${p.label} ≈ [[${p.noteName}]] · ${p.why}` +
        meta({ t: "same", k: p.kind, key: p.key, note: p.notePath }),
    ),
    "",
    `## Existing books missing a country (${d.missingCountry.length})`,
    "Fill in `country::`; the checkbox doesn't matter.",
    ...d.missingCountry.map(
      (m) =>
        `- [ ] [[${m.noteName}]] · ${field("country", "")}${meta({ t: "country", note: m.notePath })}`,
    ),
    "",
    `## On the site but not in the CSV (${d.notInCsv.length})`,
    "For information only; nothing is deleted.",
    ...d.notInCsv.map((n) => `- ${n.kind === "movies" ? "🎬" : "📚"} [[${n.noteName}]]`),
    "",
  ]
  return out.join("\n")
}

export interface ParsedLine {
  state: string // " ", "x", "-", …
  meta: Meta
  fields: Record<string, string>
  children: ParsedLine[]
  line: number
}

const LINE = /^(\s*)- \[(.)\] (.*?)\s*%%mdb (\{.*\})%%\s*$/
const FIELD = /([A-Za-z_]+)::\s*([^·]*)/g

export function parseReview(text: string): ParsedLine[] {
  const items: ParsedLine[] = []
  text.split("\n").forEach((raw, i) => {
    const m = LINE.exec(raw)
    if (!m) return
    const fields: Record<string, string> = {}
    // first non-empty value wins, so stray text can't blank out a filled-in field
    for (const f of m[3].matchAll(FIELD)) {
      const value = f[2].trim()
      if (value || !(f[1] in fields)) fields[f[1]] ||= value
    }
    const parsed: ParsedLine = {
      state: m[2].toLowerCase(),
      meta: JSON.parse(m[4]) as Meta,
      fields,
      children: [],
      line: i + 1,
    }
    if (m[1].length > 0 && items.length) items[items.length - 1].children.push(parsed)
    else items.push(parsed)
  })
  return items
}

export const splitList = (s: string | undefined) =>
  (s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
