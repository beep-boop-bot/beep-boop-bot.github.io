import fs from "fs"
import path from "path"
import { parse } from "csv-parse/sync"

export type Row = Record<string, string>

export interface LetterboxdFilm {
  key: string // "lb:<uri>"
  name: string
  year: string
  uri: string
}

export interface StoryGraphBook {
  key: string // "sg:<ISBN/UID>" or "sg:t:<title>|<surname>"
  title: string
  authors: string[]
  isbn: string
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

/** Letterboxd export: watched.csv (Date, Name, Year, Letterboxd URI) */
export function readLetterboxd(file: string): LetterboxdFilm[] {
  return readCsv(file, ["Name", "Year", "Letterboxd URI"]).map((r) => ({
    key: `lb:${r["Letterboxd URI"].trim()}`,
    name: r.Name.trim(),
    year: r.Year.trim(),
    uri: r["Letterboxd URI"].trim(),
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
      }
    })
}
