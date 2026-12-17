import fs from "fs"
import path from "path"
import crypto from "crypto"
import { lookupCountry } from "../../quartz/util/countries"
import { mainTitle, sameWork } from "./notes"

export interface Candidate {
  id: string // "tt1234567" or "/works/OL123W"
  title: string
  year: string
  url: string
  /** Canonical country names (movies only) */
  countries: string[]
  /** Country names from the API that aren't in quartz/util/countries.ts */
  unmapped: string[]
  author?: string
  /** Pre-ticked in review.md: the most likely candidate */
  preferred?: boolean
  /** IMDb vote count (movies), used for ranking */
  votes?: number
  /** The id came from an exact source (Letterboxd → Wikidata), not a title search */
  exact?: boolean
}

const USER_AGENT = "quartz-mediadb-import/1.0 (personal site build script)"

/** OMDb "errors" that just mean no usable results (vs key/limit errors, which are fatal) */
const NO_RESULTS = /not found|too many results/i

export class Resolver {
  private requests = 0

  constructor(
    private cacheDir: string,
    private omdbKey: string | undefined,
  ) {
    fs.mkdirSync(cacheDir, { recursive: true })
  }

  get hasOmdb() {
    return Boolean(this.omdbKey)
  }

  get networkRequests() {
    return this.requests
  }

  /** GET a JSON URL, caching it on disk under a hash of `cacheKey` */
  private cacheFile(cacheKey: string) {
    return path.join(
      this.cacheDir,
      crypto.createHash("sha1").update(cacheKey).digest("hex") + ".json",
    )
  }

  private async getJson(url: string, cacheKey: string, isCacheable: (j: any) => boolean) {
    const file = this.cacheFile(cacheKey)
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8"))
    this.requests++
    const res = await fetch(url, { headers: { "User-Agent": USER_AGENT } })
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${cacheKey}`)
    const json = await res.json()
    if (isCacheable(json)) fs.writeFileSync(file, JSON.stringify(json))
    return json
  }

  // ---------- Letterboxd → Wikidata ----------

  /**
   * Letterboxd film slug for a boxd.it short link, read from the redirect's Location header
   * (https://boxd.it/1UDa → https://letterboxd.com/film/chungking-express/). No page is fetched.
   */
  async letterboxdSlug(uri: string): Promise<string | undefined> {
    const file = this.cacheFile(`lb-slug:${uri}`)
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, "utf8")).slug
    this.requests++
    const res = await fetch(uri, {
      method: "HEAD",
      redirect: "manual",
      headers: { "User-Agent": USER_AGENT },
    })
    const slug = /letterboxd\.com\/film\/([^/?#]+)/.exec(res.headers.get("location") ?? "")?.[1]
    if (slug) fs.writeFileSync(file, JSON.stringify({ slug }))
    return slug
  }

  /** IMDb ids for Letterboxd slugs via Wikidata (P6127 Letterboxd film ID → P345 IMDb ID) */
  async imdbIdsForSlugs(slugs: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>()
    const unique = [...new Set(slugs)].sort()
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100)
      const values = chunk.map((s) => JSON.stringify(s)).join(" ")
      const query = `SELECT ?slug ?imdb WHERE { VALUES ?slug { ${values} } ?item wdt:P6127 ?slug ; wdt:P345 ?imdb . }`
      const json = await this.getJson(
        `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
        `wd:${chunk.join(",")}`,
        (j) => Array.isArray(j?.results?.bindings),
      )
      for (const b of json.results.bindings) {
        const imdb = b.imdb.value as string
        if (/^tt\d+$/.test(imdb) && !out.has(b.slug.value)) out.set(b.slug.value, imdb)
      }
    }
    return out
  }

  // ---------- Open Library ids for Media DB ----------

  /**
   * An id Media DB's OpenLibraryAPI can look up directly. Its "ID" import only does a real
   * lookup for editions (/books/OL…M) and ISBNs (/isbn/…); anything else, including
   * /works/OL…W, becomes a free-text search that takes the first hit (often a different book,
   * or nothing). So works are converted to one of their editions here.
   */
  /**
   * The Open Library edition for an ISBN (the copy you actually read, per StoryGraph), or
   * undefined if Open Library doesn't know that ISBN.
   */
  async editionForIsbn(isbn: string, expectedTitle?: string): Promise<string | undefined> {
    const clean = isbn.replace(/-/g, "")
    if (!/^(\d{9}[\dX]|\d{13})$/i.test(clean)) return undefined
    try {
      const j = await this.getJson(
        `https://openlibrary.org/isbn/${clean}.json`,
        `ol-isbn:${clean}`,
        (j) => typeof j?.key === "string",
      )
      if (typeof j?.key !== "string" || !j.key.startsWith("/books/")) return undefined
      // Open Library answers some unknown ISBNs with a stub record (e.g. "ASTRAL", no ISBN
      // listed), so require the ISBN on the record and, if given, a matching title
      const isbns = [...(j.isbn_13 ?? []), ...(j.isbn_10 ?? [])].map((x: string) =>
        x.replace(/-/g, ""),
      )
      if (!isbns.some((x) => sameIsbn(x, clean))) return undefined
      if (expectedTitle && !sameWork(expectedTitle, String(j.title ?? ""))) return undefined
      return j.key
    } catch {
      return undefined // 404: not in Open Library
    }
  }

  async bookImportId(raw: string): Promise<string | undefined> {
    const id = raw
      .trim()
      .replace(/^https?:\/\/openlibrary\.org/, "")
      .replace(/\.json$/, "")
    let m: RegExpExecArray | null
    if ((m = /^(?:\/books\/)?(OL\d+M)$/i.exec(id))) return `/books/${m[1].toUpperCase()}`
    if ((m = /^(?:\/isbn\/)?(\d{9}[\dX]|\d{13})$/i.exec(id.replace(/-/g, ""))))
      return `/isbn/${m[1]}`
    if (!(m = /^(?:\/works\/)?(OL\d+W)$/i.exec(id))) return undefined
    const work = m[1].toUpperCase()
    const json = await this.getJson(
      `https://openlibrary.org/works/${work}/editions.json?limit=50`,
      `ol-editions:${work}`,
      (j) => Array.isArray(j.entries),
    )
    // prefer an English edition with a cover and an ISBN; ties keep Open Library's order
    const score = (e: any) =>
      (e.languages?.some((l: any) => l.key === "/languages/eng") ? 4 : 0) +
      (e.covers?.length ? 2 : 0) +
      (e.isbn_13?.length || e.isbn_10?.length ? 1 : 0)
    let best: any
    for (const e of json.entries ?? []) if (!best || score(e) > score(best)) best = e
    return best?.key
  }

  // ---------- OMDb ----------

  private async omdb(params: Record<string, string>) {
    if (!this.omdbKey) throw new Error("OMDB_API_KEY is not set")
    const query = new URLSearchParams(params).toString()
    const json = await this.getJson(
      `https://www.omdbapi.com/?apikey=${encodeURIComponent(this.omdbKey)}&${query}`,
      `omdb:${query}`,
      // cache hits and genuine "not found"s, never key/limit errors
      (j) => j.Response === "True" || NO_RESULTS.test(j.Error ?? ""),
    )
    if (json.Response === "False" && !NO_RESULTS.test(json.Error ?? "")) {
      throw new Error(`OMDb: ${json.Error}`)
    }
    return json
  }

  private movieCandidate(j: any): Candidate {
    const { known, unknown } = mapCountries(j.Country)
    return {
      id: j.imdbID,
      title: j.Title,
      year: String(j.Year ?? "").slice(0, 4),
      url: `https://www.imdb.com/title/${j.imdbID}/`,
      countries: known,
      unmapped: unknown,
      votes: parseInt(String(j.imdbVotes ?? "").replace(/,/g, ""), 10) || 0,
    }
  }

  async movieById(imdbId: string): Promise<Candidate | undefined> {
    const j = await this.omdb({ i: imdbId })
    return j.Response === "True" ? this.movieCandidate(j) : undefined
  }

  /**
   * Candidates from the exact title+year hit, the top search hits within a year, and any
   * IMDb ids of existing notes that look like the same film, ranked by IMDb votes.
   * OMDb's exact-title hit alone is unreliable: for "Star Wars: The Force Awakens" (2015) it
   * returns a 347-vote duplicate listing, and for "The Last Jedi" a cast Q&A short.
   * Candidates with under 10% of the leader's votes are dropped as noise.
   */
  async resolveMovie(name: string, year: string, extraIds: string[] = []): Promise<Candidate[]> {
    const found = new Map<string, Candidate>()
    const exact = await this.omdb({ t: name, y: year, type: "movie" })
    if (exact.Response === "True") found.set(exact.imdbID, this.movieCandidate(exact))

    const search = await this.omdb({ s: name, type: "movie" })
    const hits: any[] = search.Response === "True" ? search.Search : []
    const y = parseInt(year, 10)
    const close = hits.filter((h) => Math.abs(parseInt(h.Year, 10) - y) <= 1).slice(0, 3)
    for (const id of [...close.map((h) => h.imdbID as string), ...extraIds]) {
      if (found.has(id)) continue
      const c = await this.movieById(id)
      if (c) found.set(id, c)
    }

    const ranked = [...found.values()].sort((a, b) => (b.votes ?? 0) - (a.votes ?? 0))
    const top = ranked[0]?.votes ?? 0
    return ranked.filter((c, i) => i === 0 || (c.votes ?? 0) >= top * 0.1)
  }

  // ---------- Open Library ----------

  private async openLibrarySearch(title: string, author: string) {
    const query = new URLSearchParams({
      title,
      author,
      limit: "3",
      fields: "key,title,author_name,first_publish_year",
    }).toString()
    return this.getJson(`https://openlibrary.org/search.json?${query}`, `ol:${query}`, (j) =>
      Array.isArray(j.docs),
    )
  }

  async resolveBook(title: string, authors: string[]): Promise<Candidate[]> {
    const author = authors[0] ?? ""
    let json = await this.openLibrarySearch(title, author)
    if (!json.docs?.length && mainTitle(title) !== title) {
      json = await this.openLibrarySearch(mainTitle(title), author)
    }
    return (json.docs ?? []).map((d: any) => ({
      id: d.key,
      title: d.title,
      year: d.first_publish_year ? String(d.first_publish_year) : "",
      url: `https://openlibrary.org${d.key}`,
      author: (d.author_name ?? []).join(", "),
      countries: [],
      unmapped: [],
    }))
  }
}

/** ISBN-13 for an ISBN-10 (or the input, if it's already 13 digits) */
export function toIsbn13(isbn: string): string {
  const s = isbn.replace(/-/g, "").toUpperCase()
  if (s.length !== 10) return s
  const core = "978" + s.slice(0, 9)
  const sum = [...core].reduce((acc, d, i) => acc + Number(d) * (i % 2 ? 3 : 1), 0)
  return core + ((10 - (sum % 10)) % 10)
}

/** Whether two ISBNs (10 or 13 digits) identify the same edition */
export const sameIsbn = (a: string, b: string) => toIsbn13(a) === toIsbn13(b)

/** OMDb "United States, United Kingdom" -> canonical names via the site's country table */
export function mapCountries(raw: unknown): { known: string[]; unknown: string[] } {
  const known: string[] = []
  const unknown: string[] = []
  for (const name of String(raw ?? "").split(",")) {
    const n = name.trim()
    if (!n || n === "N/A") continue
    const c = lookupCountry(n)
    if (!c) unknown.push(n)
    else if (!known.includes(c.name)) known.push(c.name)
  }
  return { known, unknown }
}

/** Minimal .env reader (KEY=value lines), so no extra dependency is needed */
export function readEnv(file: string): Record<string, string> {
  if (!fs.existsSync(file)) return {}
  const env: Record<string, string> = {}
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line)
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, "$2")
  }
  return env
}
