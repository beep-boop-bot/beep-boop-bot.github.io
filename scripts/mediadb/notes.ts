import fs from "fs"
import path from "path"
import matter from "gray-matter"
import yaml from "js-yaml"

export interface Note {
  /** Path relative to the repo/vault root, e.g. content/mediadb/movies/Heat (1995).md */
  path: string
  /** File name without extension, usable as an Obsidian [[wikilink]] */
  name: string
  fm: Record<string, unknown>
}

export function loadNotes(dir: string): Note[] {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .map((f) => {
      const file = path.join(dir, f)
      const { data } = matter(fs.readFileSync(file), {
        engines: { yaml: (s) => yaml.load(s, { schema: yaml.JSON_SCHEMA }) as object },
      })
      return { path: file, name: f.replace(/\.md$/, ""), fm: data }
    })
}

const ARTICLES = /^(the|a|an) /

/** Comparable form of a title: no accents, punctuation, case, or leading article */
export function normalize(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’‘`ʼʻ]/g, "") // incl. modifier apostrophes, as in “ʼOromāy”
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .replace(ARTICLES, "")
}

/** Title without a subtitle: "Guns, Germs, and Steel: The Fates…" -> "Guns, Germs, and Steel" */
export function mainTitle(s: string): string {
  return s.split(/:| - | — /)[0]
}

const STOPWORDS = new Set(["the", "a", "an", "of", "and", "part", "movie", "film"])
const words = (normalized: string) => normalized.split(" ").filter((w) => w && !STOPWORDS.has(w))

/**
 * Loose title similarity on already-normalized titles: every significant word of the shorter
 * title appears in the longer one ("star wars force awakens" ⊂ "star wars episode vii force awakens").
 */
export function similarTitles(a: string, b: string): boolean {
  const [short, long] = [words(a), words(b)].sort((x, y) => x.length - y.length)
  if (short.length < 2 && short.join("").length < 5) return false
  const set = new Set(long)
  return short.length > 0 && short.every((w) => set.has(w))
}

/** Title reduced for comparing against API results: no "(Series Book 2)" or subtitle */
export function titleKey(s: string): string {
  return normalize(mainTitle(s.replace(/\([^)]*\)/g, " ")))
}

/** Whether an API result's title plausibly is the CSV title */
export function sameWork(csvTitle: string, resultTitle: string): boolean {
  const a = titleKey(csvTitle)
  const b = titleKey(resultTitle)
  return a === b || similarTitles(a, b)
}

export function surname(author: string): string {
  const parts = normalize(author).split(" ")
  return parts[parts.length - 1] ?? ""
}

export function bookKey(title: string, authors: string[]): string {
  return `${normalize(mainTitle(title))}|${surname(authors[0] ?? "")}`
}

const asList = (v: unknown): string[] =>
  Array.isArray(v) ? v.map(String) : typeof v === "string" && v ? [v] : []

export function noteTitles(note: Note): string[] {
  const titles = [note.fm.title, note.fm.englishTitle].filter(
    (t): t is string => typeof t === "string" && t.length > 0,
  )
  return [...new Set(titles)]
}

export const noteYear = (note: Note): number => parseInt(String(note.fm.year ?? ""), 10)
export const noteAuthors = (note: Note): string[] => asList(note.fm.author ?? note.fm.authors)

export type Match =
  | { kind: "linked" | "exact"; note: Note }
  | { kind: "possible"; note: Note; why: string }
  | { kind: "none" }

/** Match a Letterboxd film against movie notes */
export function matchFilm(film: { name: string; year: string; uri: string }, notes: Note[]): Match {
  const linked = notes.find((n) => n.fm.letterboxd === film.uri)
  if (linked) return { kind: "linked", note: linked }

  const title = normalize(film.name)
  const year = parseInt(film.year, 10)
  const sameTitle = notes.filter((n) => noteTitles(n).some((t) => normalize(t) === title))
  const exact = sameTitle.find((n) => noteYear(n) === year)
  if (exact) return { kind: "exact", note: exact }

  const nearYear = sameTitle.find((n) => Math.abs(noteYear(n) - year) <= 1)
  if (nearYear) return { kind: "possible", note: nearYear, why: `year ${noteYear(nearYear)}` }

  // same year and one title contains the other ("Dune: Part Two" vs "Dune Part Two")
  const contained = notes.find(
    (n) =>
      noteYear(n) === year &&
      noteTitles(n).some((t) => {
        const nt = normalize(t)
        return similarTitles(nt, title)
      }),
  )
  if (contained) return { kind: "possible", note: contained, why: "similar title" }
  return { kind: "none" }
}

/** Match a StoryGraph book against book notes */
export function matchBook(
  book: { key: string; title: string; authors: string[] },
  notes: Note[],
): Match {
  const linked = notes.find((n) => n.fm.storygraph === book.key.replace(/^sg:/, ""))
  if (linked) return { kind: "linked", note: linked }

  const title = normalize(mainTitle(book.title))
  const surnames = book.authors.map(surname)
  const titleMatches = notes.filter((n) =>
    noteTitles(n).some((t) => normalize(mainTitle(t)) === title),
  )
  const exact = titleMatches.find((n) => noteAuthors(n).some((a) => surnames.includes(surname(a))))
  if (exact) return { kind: "exact", note: exact }
  if (titleMatches[0]) return { kind: "possible", note: titleMatches[0], why: "different author" }

  const contained = notes.find(
    (n) =>
      noteAuthors(n).some((a) => surnames.includes(surname(a))) &&
      noteTitles(n).some((t) => {
        const nt = normalize(t)
        return similarTitles(nt, title)
      }),
  )
  if (contained) return { kind: "possible", note: contained, why: "similar title" }
  return { kind: "none" }
}

/** YAML-safe scalar for a hand-inserted frontmatter line */
const scalar = (v: string) => JSON.stringify(v)

/** Frontmatter lines for a key: a scalar, or a block list */
export function yamlLines(key: string, value: string | string[]): string[] {
  if (!Array.isArray(value)) return [`${key}: ${scalar(value)}`]
  return value.length ? [`${key}:`, ...value.map((v) => `  - ${scalar(v)}`)] : [`${key}: []`]
}

const EMPTY_VALUE = /^\s*(""|''|\[\]|null|~)?\s*$/

/**
 * Add frontmatter lines to a note's raw text without re-serializing the existing YAML.
 * Missing keys are inserted just before the closing `---`; a key that is present but empty
 * (`country:` / `country: ""` / `country: []`) is filled in place. Keys with a value are left alone.
 */
export function insertFrontmatter(raw: string, entries: [string, string | string[]][]): string {
  const lines = raw.split("\n")
  if (lines[0].trim() !== "---") throw new Error("note has no frontmatter")
  let end = lines.findIndex((l, i) => i > 0 && l.trim() === "---")
  if (end < 0) throw new Error("unterminated frontmatter")

  for (const [key, value] of entries) {
    const at = lines.findIndex((l, i) => i > 0 && i < end && l.startsWith(`${key}:`))
    const newLines = yamlLines(key, value)
    if (at < 0) {
      lines.splice(end, 0, ...newLines)
      end += newLines.length
      continue
    }
    const rest = lines[at].slice(key.length + 1)
    const hasBlockValue = at + 1 < end && /^\s+(-|\S)/.test(lines[at + 1])
    if (EMPTY_VALUE.test(rest) && !hasBlockValue) {
      lines.splice(at, 1, ...newLines)
      end += newLines.length - 1
    }
  }
  return lines.join("\n")
}
