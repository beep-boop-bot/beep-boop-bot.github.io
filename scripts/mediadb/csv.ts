import fs from "fs"
import path from "path"
import { parse } from "csv-parse/sync"

export type Row = Record<string, string>

export interface LetterboxdFilm {
  key: string // "lb:<uri>"
  name: string
  year: string
  uri: string
  /** Date the film was logged on Letterboxd (watched.csv `Date`), not necessarily watched */
  logged: string
}

export interface StoryGraphBook {
  key: string // "sg:<ISBN/UID>" or "sg:t:<title>|<surname>"
  title: string
  authors: string[]
  isbn: string
  /** `Last Date Read`, e.g. "2026/01/08" ("" if unknown) */
  lastRead: string
}

/** Newest .csv in a folder (by name, then mtime), so dated exports can pile up */
export function latestCsv(dir: string): string | undefined {
  if (!fs.existsSync(dir)) return undefined
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith(".csv"))
    .map((f) => path.join(dir, f))
  files.sort((a, b) => b.localeCompare(a) || fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  return files[0]
}

export function readCsv(file: string, required: string[]): Row[] {
  const rows = parse(fs.readFileSync(file), {
    columns: true,
    bom: true,
    skip_empty_lines: true,
    relax_column_count: true,
  }) as Row[]
  const headers = rows.length ? Object.keys(rows[0]) : []
  const missing = required.filter((h) => !headers.includes(h))
  if (missing.length) {
    throw new Error(
      `${file} is missing column(s) ${missing.map((m) => `"${m}"`).join(", ")}.\n` +
        `Found: ${headers.join(", ") || "(no rows)"}`,
    )
  }
  return rows
}

/**
 * Films logged on or before this date were a catch-up of films watched long before
 * (the Letterboxd account was filled in over 2023-05-01/02), so their log date isn't a
 * watch date. Films logged later were logged the day they were watched.
 */
export const BACKLOG_END = "2023-05-02"
/** Later catch-up batches whose log date isn't a watch date either */
export const EXCLUDED_LOG_DATES = new Set(["2026-10-11"])

/** YYYY-MM-DD or YYYY/MM/DD (optionally with a time) → YYYY-MM-DD */
export function isoDate(value: string): string | undefined {
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T\s])/.exec(value.trim())
  return m ? `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}` : undefined
}

/** The day the StoryGraph account was set up; reads "finished" that day weren't */
export const STORYGRAPH_SETUP_DATES = new Set(["2023-04-30"])

/**
 * StoryGraph `Last Date Read` → YYYY-MM-DD, or a bare YYYY for Jan 1 dates, which is what
 * StoryGraph stores when only the year of a past read was entered. Setup-day dates are dropped.
 */
export function readDate(value: string): string | undefined {
  const d = isoDate(value)
  if (!d || STORYGRAPH_SETUP_DATES.has(d)) return undefined
  return d.endsWith("-01-01") ? d.slice(0, 4) : d
}

/** Watch date for a Letterboxd log date, or undefined if it was a catch-up log */
export function watchDate(logged: string): string | undefined {
  const d = isoDate(logged)
  return d && d > BACKLOG_END && !EXCLUDED_LOG_DATES.has(d) ? d : undefined
}

/** Letterboxd export: watched.csv (Date, Name, Year, Letterboxd URI) */
export function readLetterboxd(file: string): LetterboxdFilm[] {
  return readCsv(file, ["Name", "Year", "Letterboxd URI"]).map((r) => ({
    key: `lb:${r["Letterboxd URI"].trim()}`,
    name: r.Name.trim(),
    year: r.Year.trim(),
    uri: r["Letterboxd URI"].trim(),
    logged: (r.Date ?? "").trim(),
  }))
}

/** StoryGraph export; only books with Read Status = read */
export function readStoryGraph(
  file: string,
  bookKey: (title: string, authors: string[]) => string,
): StoryGraphBook[] {
  return readCsv(file, ["Title", "Authors", "ISBN/UID", "Read Status"])
    .filter((r) => r["Read Status"].trim() === "read")
    .map((r) => {
      const authors = r.Authors.split(",")
        .map((a) => a.trim())
        .filter(Boolean)
      const isbn = r["ISBN/UID"].trim()
      return {
        key: isbn ? `sg:${isbn}` : `sg:t:${bookKey(r.Title, authors)}`,
        title: r.Title.trim(),
        authors,
        isbn,
        lastRead: (r["Last Date Read"] ?? "").trim(),
      }
    })
}
