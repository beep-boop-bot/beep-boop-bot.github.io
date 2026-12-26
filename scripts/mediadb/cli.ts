/**
 * Letterboxd / StoryGraph → Media DB import workflow.
 *
 *   npm run media:diff                 CSVs in imports/ vs content/mediadb → imports/review.md
 *   npm run media:stage                ticked review items → stub notes in imports/stage/
 *   (Obsidian) right-click imports/stage/movies → "Import folder as Media DB entries"
 *   npm run media:finish               remove stubs that Media DB has imported
 *   npm run media:backfill-country     add OMDb countries to existing movie notes (--write to apply)
 *   npm run media:backfill-dates       add lastRead/lastWatched from the CSVs (--write to apply)
 */
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { lookupCountry } from "../../quartz/util/countries"
import {
  BACKLOG_END,
  EXCLUDED_LOG_DATES,
  latestCsv,
  readDate,
  readLetterboxd,
  readStoryGraph,
  STORYGRAPH_SETUP_DATES,
  watchDate,
} from "./csv"
import {
  Match,
  Note,
  bookKey,
  insertFrontmatter,
  loadNotes,
  matchBook,
  mainTitle,
  matchFilm,
  normalize,
  sameWork,
} from "./notes"
import { Candidate, Resolver, readEnv } from "./resolve"
import {
  AddItem,
  Kind,
  ParsedLine,
  PossibleItem,
  ReviewData,
  parseReview,
  renderReview,
  splitList,
} from "./review"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const IMPORTS = path.join(ROOT, "imports")
const REVIEW = path.join(IMPORTS, "review.md")
const DECISIONS = path.join(IMPORTS, "decisions.json")
const STAGE = path.join(IMPORTS, "stage")
const NOTE_DIRS: Record<Kind, string> = {
  movies: path.join(ROOT, "content/mediadb/movies"),
  books: path.join(ROOT, "content/mediadb/books"),
}
const LINK_FIELD: Record<Kind, string> = { movies: "letterboxd", books: "storygraph" }

const rel = (p: string) => path.relative(ROOT, p)
const today = () => new Date().toISOString().slice(0, 10)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

type Decisions = { ignore: string[] }
const readDecisions = (): Decisions =>
  fs.existsSync(DECISIONS) ? JSON.parse(fs.readFileSync(DECISIONS, "utf8")) : { ignore: [] }

function resolver() {
  const env = { ...readEnv(path.join(ROOT, ".env")), ...process.env }
  return new Resolver(path.join(IMPORTS, ".cache"), env.OMDB_API_KEY || undefined)
}

/** Value stored on a note's letterboxd:/storygraph: field for a CSV key */
const linkValue = (key: string) => key.replace(/^(lb|sg):/, "")

// ---------------------------------------------------------------- diff

/**
 * Pre-tick the most likely candidate (a suggestion; you confirm it in review.md):
 * an exact title match beats a loose one ("…(SparkNotes Literature Guide)"), and ties go to
 * the API's ranking, which usually puts the original work first.
 */
function preferBest(title: string, candidates: Candidate[]) {
  if (candidates.length < 2) return
  const want = normalize(mainTitle(title))
  const exact = candidates.find((c) => normalize(mainTitle(c.title)) === want)
  const best = exact ?? candidates.find((c) => sameWork(title, c.title))
  if (best) best.preferred = true
}

async function diff() {
  const lbFile = latestCsv(path.join(IMPORTS, "letterboxd"))
  const sgFile = latestCsv(path.join(IMPORTS, "storygraph"))
  if (!lbFile && !sgFile) {
    throw new Error("No CSVs found. Put exports in imports/letterboxd/ and imports/storygraph/.")
  }

  const notes: Record<Kind, Note[]> = {
    movies: loadNotes(NOTE_DIRS.movies),
    books: loadNotes(NOTE_DIRS.books),
  }
  const ignored = new Set(readDecisions().ignore)
  // links count from any category: OMDb files some films as series, etc.
  const linkedNote = new Map(
    allMediaNotes().flatMap((n) => linkKeys(n).map((k) => [k, n] as const)),
  )
  const matchLinked = <T>(key: string, match: () => T) => {
    const note = linkedNote.get(key)
    return note ? ({ kind: "linked", note } as const) : match()
  }
  const res = resolver()
  let omdbError: string | undefined = res.hasOmdb
    ? undefined
    : "not looked up (no OMDb key) — type an IMDb id (tt…) in the id field"

  const adds: AddItem[] = []
  const possible: PossibleItem[] = []
  const matched = new Set<string>()
  const stats: string[] = []
  if (!res.hasOmdb) {
    stats.push(
      "⚠ OMDB_API_KEY isn't set, so movies weren't looked up. Add it to .env and re-run `npm run media:diff`.",
    )
  }
  const byId: Record<Kind, Map<string, Note>> = {
    movies: new Map(notes.movies.map((n) => [String(n.fm.id), n])),
    books: new Map(notes.books.map((n) => [String(n.fm.id), n])),
  }
  /** If a looked-up id already belongs to a note, it's the same title: link instead of adding */
  const linkById = (
    kind: Kind,
    key: string,
    label: string,
    title: string,
    candidates: Candidate[],
  ) => {
    // only the top result counts, and only if its title fits: search hits are often other
    // books in a series ("The Three-Body Problem" ranks "The Dark Forest (…Series Book 2)" first)
    const top = candidates[0]
    const note =
      top && (top.exact || sameWork(title, top.title)) ? byId[kind].get(top.id) : undefined
    if (!note) return false
    matched.add(note.path)
    const why = `same ${kind === "movies" ? "IMDb" : "Open Library"} id`
    // two CSV rows on one note: leave both unticked for a human to decide
    const clash = possible.filter((p) => p.notePath === rel(note.path) && p.why === why)
    for (const p of clash) {
      p.ticked = false
      p.why = `${why} ⚠ also matched by another row`
    }
    possible.push({
      kind,
      key,
      label,
      noteName: note.name,
      notePath: rel(note.path),
      why: clash.length ? `${why} ⚠ also matched by another row` : why,
      ticked: clash.length === 0,
    })
    return true
  }

  // ---- movies
  if (lbFile) {
    const films = [...new Map(readLetterboxd(lbFile).map((f) => [f.key, f])).values()]
    let skipped = 0

    // Exact ids first: Letterboxd short link → film slug → Wikidata → IMDb id.
    // This finds films whose Letterboxd title differs from OMDb's ("Chungking Express",
    // "Harry Potter and the Philosopher's Stone"); title search is only the fallback.
    const unmatched = films.filter((f) => {
      if (ignored.has(f.key)) return false
      const k = matchLinked(f.key, () => matchFilm(f, notes.movies)).kind
      return k !== "linked" && k !== "exact"
    })
    const imdbByKey = new Map<string, string>()
    try {
      const slugByKey = new Map<string, string>()
      for (const f of unmatched) {
        const before = res.networkRequests
        const slug = await res.letterboxdSlug(f.uri)
        if (slug) slugByKey.set(f.key, slug)
        if (res.networkRequests > before) await sleep(300) // be polite to Letterboxd
      }
      const imdbBySlug = await res.imdbIdsForSlugs([...slugByKey.values()])
      for (const [key, slug] of slugByKey) {
        const imdb = imdbBySlug.get(slug)
        if (imdb) imdbByKey.set(key, imdb)
      }
      stats.push(
        `Letterboxd → Wikidata gave exact IMDb ids for ${imdbByKey.size} of ${unmatched.length} unmatched films`,
      )
    } catch (e) {
      console.warn(
        `Letterboxd/Wikidata lookup failed (${(e as Error).message}); using title search`,
      )
    }

    for (const film of films) {
      if (ignored.has(film.key)) {
        skipped++
        continue
      }
      const m = matchLinked(film.key, () => matchFilm(film, notes.movies))
      if (m.kind === "linked" || m.kind === "exact") {
        matched.add(m.note.path)
        continue
      }
      const label = `**${film.name}** (${film.year})`
      let candidates: Candidate[] = []
      const exactId = imdbByKey.get(film.key)
      if (exactId) {
        // exact id; OMDb only adds the title and countries
        let c: Candidate | undefined
        if (!omdbError) {
          try {
            c = await res.movieById(exactId)
          } catch (e) {
            omdbError = `OMDb lookup stopped: ${(e as Error).message}`
            console.warn(omdbError)
          }
        }
        candidates = [
          {
            ...(c ?? {
              id: exactId,
              title: film.name,
              year: film.year,
              url: `https://www.imdb.com/title/${exactId}/`,
              countries: [],
              unmapped: [],
            }),
            exact: true,
          },
        ]
      } else if (!omdbError) {
        try {
          // include the IMDb id of a similar-looking existing note so it can win the ranking
          const noteId = m.kind === "possible" ? String(m.note.fm.id ?? "") : ""
          candidates = await res.resolveMovie(
            film.name,
            film.year,
            /^tt\d+$/.test(noteId) ? [noteId] : [],
          )
        } catch (e) {
          omdbError = `OMDb lookup stopped: ${(e as Error).message}`
          console.warn(omdbError)
        }
      }
      if (linkById("movies", film.key, label, film.name, candidates)) continue
      const warnings: string[] = []
      if (m.kind === "possible") {
        possible.push({
          kind: "movies",
          key: film.key,
          label,
          noteName: m.note.name,
          notePath: rel(m.note.path),
          why: m.why,
        })
        warnings.push(`possible match: [[${m.note.name}]]`)
      }
      if (omdbError) warnings.push(omdbError)
      else if (candidates.length === 0)
        warnings.push("not found on OMDb — type an IMDb id (tt…) in the id field")
      else if (candidates.length > 1) warnings.push("pick a candidate below")
      // candidates are ranked by IMDb votes: suggest the most-voted one, unless all are obscure
      const lowConfidence =
        candidates.length > 0 && !candidates[0].exact && (candidates[0].votes ?? 0) < 100
      if (lowConfidence) {
        warnings.push(
          "only low-vote IMDb matches — check, or type the right IMDb id (tt…) in the id field",
        )
      } else if (candidates.length > 1) candidates[0].preferred = true
      const single = candidates.length === 1 ? candidates[0] : undefined
      if (single?.unmapped.length) {
        warnings.push(
          `not on the map: ${single.unmapped.join(", ")} — add a current country if you like`,
        )
      }
      adds.push({
        kind: "movies",
        key: film.key,
        title: film.name,
        year: film.year,
        candidates,
        warnings,
        country: single?.countries ?? [],
      })
    }
    stats.push(
      `Letterboxd: ${films.length} watched · ${matched.size} already on the site · ` +
        `${adds.length} to add · ${skipped} ignored`,
    )
  }

  // ---- books
  if (sgFile) {
    const before = { matched: matched.size, adds: adds.length }
    const books = [...new Map(readStoryGraph(sgFile, bookKey).map((b) => [b.key, b])).values()]
    let skipped = 0
    for (const book of books) {
      if (ignored.has(book.key)) {
        skipped++
        continue
      }
      const m = matchLinked(book.key, () => matchBook(book, notes.books))
      if (m.kind === "linked" || m.kind === "exact") {
        matched.add(m.note.path)
        continue
      }
      const label = `**${book.title}** — ${book.authors.join(", ")}`
      const warnings: string[] = []
      let candidates: Candidate[] = []
      try {
        const before = res.networkRequests
        candidates = await res.resolveBook(book.title, book.authors)
        if (res.networkRequests > before) await sleep(300) // be polite to Open Library
      } catch (e) {
        warnings.push(`Open Library lookup failed: ${(e as Error).message}`)
      }
      if (linkById("books", book.key, label, book.title, candidates)) continue
      preferBest(book.title, candidates)
      if (m.kind === "possible") {
        possible.push({
          kind: "books",
          key: book.key,
          label,
          noteName: m.note.name,
          notePath: rel(m.note.path),
          why: m.why,
        })
        warnings.push(`possible match: [[${m.note.name}]]`)
      }
      if (candidates.length === 0)
        warnings.push("not found on Open Library — type a /works/OL…W id in the id field")
      else if (candidates.length > 1) warnings.push("pick a candidate below")
      adds.push({
        kind: "books",
        key: book.key,
        title: book.title,
        authors: book.authors,
        candidates,
        warnings,
        country: [],
      })
    }
    stats.push(
      `StoryGraph: ${books.length} read · ${matched.size - before.matched} already on the site · ` +
        `${adds.length - before.adds} to add · ${skipped} ignored`,
    )
  }

  const possibleNotes = new Set(possible.map((p) => p.notePath))
  const notInCsv = (Object.keys(notes) as Kind[])
    .filter((k) => (k === "movies" ? lbFile : sgFile))
    .flatMap((kind) =>
      notes[kind]
        .filter((n) => !matched.has(n.path) && !possibleNotes.has(rel(n.path)))
        .map((n) => ({ kind, noteName: n.name })),
    )
  const missingCountry = notes.books
    .filter(
      (n) =>
        splitList(Array.isArray(n.fm.country) ? n.fm.country.join(",") : String(n.fm.country ?? ""))
          .length === 0,
    )
    .map((n) => ({ noteName: n.name, notePath: rel(n.path) }))
  const moviesMissingCountry = notes.movies.filter((n) => !n.fm.country).length
  if (moviesMissingCountry) {
    stats.push(
      `${moviesMissingCountry} existing movies have no country — run \`npm run media:backfill-country\``,
    )
  }

  const data: ReviewData = {
    date: today(),
    sources: { letterboxd: lbFile && rel(lbFile), storygraph: sgFile && rel(sgFile) },
    adds,
    possible,
    missingCountry,
    notInCsv,
    stats,
  }

  if (fs.existsSync(REVIEW)) {
    const backup = path.join(IMPORTS, `review.${Date.now()}.bak.md`)
    fs.renameSync(REVIEW, backup)
    console.log(`Previous review saved as ${rel(backup)}`)
  }
  fs.writeFileSync(REVIEW, renderReview(data))
  console.log(stats.join("\n"))
  console.log(
    `${possible.length} possible matches · ${notInCsv.length} on the site but not in the CSV`,
  )
  console.log(`${res.networkRequests} API requests (others from cache)`)
  console.log(`\nReview: ${rel(REVIEW)}`)
}

// ---------------------------------------------------------------- stage

function canonicalCountries(names: string[]): { ok: string[]; bad: string[] } {
  const ok: string[] = []
  const bad: string[] = []
  for (const n of names) {
    const c = lookupCountry(n)
    if (c) ok.includes(c.name) || ok.push(c.name)
    else bad.push(n)
  }
  return { ok, bad }
}

const safeFileName = (s: string) =>
  s
    .replace(/[\\/:*?"<>|#^[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim()

function stubText(id: string, countries: string[], link: [string, string]): string {
  const lines = ["---", `id: ${JSON.stringify(id)}`]
  if (countries.length) lines.push("country:", ...countries.map((c) => `  - ${JSON.stringify(c)}`))
  lines.push(`${link[0]}: ${JSON.stringify(link[1])}`, "---", "")
  return lines.join("\n")
}

/** Every Media DB note on the site (all categories: OMDb sometimes files a film as a series) */
function allMediaNotes(): Note[] {
  const root = path.join(ROOT, "content/mediadb")
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) => loadNotes(path.join(root, d.name)))
}

/** CSV keys a note is linked to via its letterboxd:/storygraph: fields */
function linkKeys(n: Note): string[] {
  return [
    n.fm.letterboxd ? `lb:${n.fm.letterboxd}` : undefined,
    n.fm.storygraph ? `sg:${n.fm.storygraph}` : undefined,
  ].filter((k): k is string => k !== undefined)
}

async function stage() {
  if (!fs.existsSync(REVIEW))
    throw new Error("No imports/review.md — run npm run media:diff first.")
  const items = parseReview(fs.readFileSync(REVIEW, "utf8"))
  const errors: string[] = []
  const stubs: { file: string; text: string }[] = []
  const noteEdits = new Map<string, [string, string | string[]][]>()
  const ignore: string[] = []
  const linkedKeys = new Set<string>()
  const noCountry: string[] = []
  // already imported or linked: re-running stage after an import must not re-create stubs
  const siteNotes = allMediaNotes()
  const onSite = new Set(siteNotes.flatMap(linkKeys))
  const noteById = new Map(siteNotes.map((n) => [String(n.fm.id), n]))
  let skippedOnSite = 0
  const res = resolver()

  const addEdit = (notePath: string, entry: [string, string | string[]]) =>
    noteEdits.set(notePath, [...(noteEdits.get(notePath) ?? []), entry])

  for (const item of items) {
    const m = item.meta
    if (m.t === "same" && item.state === "x") {
      linkedKeys.add(m.key)
      addEdit(m.note, [LINK_FIELD[m.k], linkValue(m.key)])
    }
  }

  for (const item of items) {
    const m = item.meta
    const at = `review.md line ${item.line}`
    if (m.t === "add") {
      if (item.state === "-") {
        ignore.push(m.key)
        continue
      }
      if (item.state !== "x") continue
      if (onSite.has(m.key)) {
        skippedOnSite++
        continue
      }
      if (linkedKeys.has(m.key)) {
        errors.push(`${at}: "${m.title}" is ticked both to add and as the same as an existing note`)
        continue
      }
      const chosen = item.children.filter((c: ParsedLine) => c.state === "x")
      if (chosen.length > 1) {
        errors.push(`${at}: "${m.title}" has more than one candidate ticked`)
        continue
      }
      const child = chosen[0]?.meta.t === "cand" ? chosen[0].meta : undefined
      let id = item.fields.id || child?.id || m.id
      if (!id) {
        errors.push(`${at}: "${m.title}" needs a candidate ticked or an id filled in`)
        continue
      }
      const existing = noteById.get(id)
      if (existing) {
        errors.push(
          `${at}: "${m.title}" is already on the site as [[${existing.name}]] (same id) — untick it, ` +
            `or re-run media:diff to get a "same as" line to tick`,
        )
        continue
      }
      if (m.k === "books") {
        // the exact edition from the StoryGraph ISBN beats a work → edition guess, which can
        // land on a mis-filed edition (Harry Potter's work gave a "Literature Guide");
        // an id typed in review.md still wins
        const isbnEdition = item.fields.id
          ? undefined
          : await res.editionForIsbn(linkValue(m.key), m.title)
        const importId = isbnEdition ?? (await res.bookImportId(id))
        if (!importId) {
          errors.push(
            `${at}: "${m.title}" id "${id}" isn't an Open Library work (/works/OL…W), edition (OL…M) or ISBN`,
          )
          continue
        }
        id = importId
      }
      const typed = splitList(item.fields.country)
      const { ok, bad } = canonicalCountries(typed.length ? typed : (child?.countries ?? []))
      if (bad.length) {
        errors.push(
          `${at}: unknown country ${bad.map((b) => `"${b}"`).join(", ")} for "${m.title}"`,
        )
        continue
      }
      if (m.k === "books" && ok.length === 0) {
        noCountry.push(m.title)
      }
      const name = safeFileName(m.k === "movies" ? `${m.title} (${m.year})` : m.title)
      stubs.push({
        file: path.join(STAGE, m.k, `${name}.md`),
        text: stubText(id, ok, [LINK_FIELD[m.k], linkValue(m.key)]),
      })
    } else if (m.t === "country") {
      const typed = splitList(item.fields.country)
      if (!typed.length) continue
      const { ok, bad } = canonicalCountries(typed)
      if (bad.length) errors.push(`${at}: unknown country ${bad.map((b) => `"${b}"`).join(", ")}`)
      else addEdit(m.note, ["country", ok])
    }
  }

  if (errors.length) {
    console.error(`Nothing was changed. Fix these in imports/review.md:\n- ${errors.join("\n- ")}`)
    process.exitCode = 1
    return
  }

  if (noCountry.length) {
    console.log(
      `Staging ${noCountry.length} books without a country (you can add it to the notes later):`,
    )
    console.log(noCountry.map((t) => `  - ${t}`).join("\n"))
  }
  for (const s of stubs) {
    fs.mkdirSync(path.dirname(s.file), { recursive: true })
    fs.writeFileSync(s.file, s.text)
  }
  for (const [notePath, entries] of noteEdits) {
    const file = path.join(ROOT, notePath)
    fs.writeFileSync(file, insertFrontmatter(fs.readFileSync(file, "utf8"), entries))
  }
  if (ignore.length) {
    const d = readDecisions()
    d.ignore = [...new Set([...d.ignore, ...ignore])].sort()
    fs.writeFileSync(DECISIONS, JSON.stringify(d, null, 2) + "\n")
  }

  const count = (k: Kind) =>
    stubs.filter((s) => s.file.includes(`${path.sep}${k}${path.sep}`)).length
  console.log(
    `Staged ${count("movies")} movies and ${count("books")} books · updated ${noteEdits.size} existing notes · ` +
      `${ignore.length} newly ignored · ${skippedOnSite} already on the site`,
  )
  if (stubs.length) {
    // one import step per folder that has stubs, each with its own API (movies and books
    // need different ones, so "same for books" was easy to misread)
    const steps = [
      `Settings → Media DB → turn OFF "Open note in new tab" (otherwise one tab per entry).`,
      ...(count("movies")
        ? [
            `Movies: right-click imports/stage/movies → "Import folder as Media DB entries"\n` +
              `       API to search: OMDbAPI · Append note content: ON · Lookup by: ID · property: id`,
          ]
        : []),
      ...(count("books")
        ? [
            `Books: right-click imports/stage/books → "Import folder as Media DB entries"\n` +
              `       API to search: OpenLibraryAPI · Append note content: ON · Lookup by: ID · property: id`,
          ]
        : []),
      `Run: npm run media:finish`,
    ]
    console.log(`\nNext, in Obsidian:\n${steps.map((s, i) => `  ${i + 1}. ${s}`).join("\n")}`)
  }
}

// ---------------------------------------------------------------- finish

function finish() {
  let removed = 0
  const left: string[] = []
  // match on id, or on the letterboxd:/storygraph: link that "Append note content" copies over
  // (Media DB may store a different id than the stub's, e.g. after a search-based lookup)
  const notes = allMediaNotes()
  const byId = new Map(notes.map((n) => [String(n.fm.id), n]))
  const byLink = new Map(notes.flatMap((n) => linkKeys(n).map((k) => [k, n] as const)))
  for (const kind of Object.keys(NOTE_DIRS) as Kind[]) {
    const dir = path.join(STAGE, kind)
    if (!fs.existsSync(dir)) continue
    for (const stub of loadNotes(dir)) {
      const note =
        byId.get(String(stub.fm.id)) ??
        linkKeys(stub)
          .map((k) => byLink.get(k))
          .find(Boolean)
      if (!note) {
        left.push(`${rel(stub.path)} (id ${stub.fm.id})`)
        continue
      }
      if (stub.fm.country && !note.fm.country) {
        console.warn(
          `⚠ ${rel(note.path)} was created without country — was "Append note content" on?`,
        )
        continue
      }
      fs.unlinkSync(stub.path)
      removed++
    }
  }
  console.log(`Removed ${removed} imported stubs.`)
  if (left.length) console.log(`Not imported yet:\n- ${left.join("\n- ")}`)
  const reports = fs.readdirSync(ROOT).filter((f) => f.startsWith("MDB - bulk import error report"))
  if (reports.length) console.log(`Media DB error reports: ${reports.join(", ")}`)
}

// ---------------------------------------------------------------- backfill-country

async function backfillCountry(write: boolean) {
  const res = resolver()
  if (!res.hasOmdb) throw new Error("Set OMDB_API_KEY in .env first.")
  const todo = loadNotes(NOTE_DIRS.movies).filter(
    (n) => !n.fm.country && /^tt\d+$/.test(String(n.fm.id ?? "")),
  )
  let changed = 0
  const unmapped: string[] = []
  const missing: string[] = []
  for (const note of todo) {
    let c: Candidate | undefined
    try {
      c = await res.movieById(String(note.fm.id))
    } catch (e) {
      console.warn(`Stopped: ${(e as Error).message}. Re-run later; finished lookups are cached.`)
      break
    }
    if (!c || c.countries.length === 0) {
      missing.push(note.name)
      continue
    }
    if (c.unmapped.length) unmapped.push(`${note.name}: ${c.unmapped.join(", ")}`)
    changed++
    if (write) {
      fs.writeFileSync(
        note.path,
        insertFrontmatter(fs.readFileSync(note.path, "utf8"), [["country", c.countries]]),
      )
    } else if (changed <= 10) {
      console.log(`${note.name} → ${c.countries.join(", ")}`)
    }
  }
  console.log(
    `${write ? "Updated" : "Would update"} ${changed} of ${todo.length} movies` +
      `${write ? "" : " (dry run; add --write to apply)"} · ${res.networkRequests} OMDb requests`,
  )
  if (unmapped.length)
    console.log(`Countries not on the map (left out):\n- ${unmapped.join("\n- ")}`)
  if (missing.length) console.log(`No country from OMDb:\n- ${missing.join("\n- ")}`)
}

// ---------------------------------------------------------------- backfill-dates

/**
 * Fill empty lastRead (books, from StoryGraph `Last Date Read`) and lastWatched (movies, from
 * the Letterboxd log date, skipping catch-up logs) so the map's date filter has data.
 * Only linked or exact matches are written; existing values are never overwritten.
 */
function backfillDates(write: boolean) {
  type Source = { label: string; date: string | undefined; match: Match }
  const run = (kind: Kind, field: string, sources: Source[], skipped: string) => {
    // latest date per note, in case several CSV rows match the same note
    const dates = new Map<Note, string>()
    let undated = 0
    let unmatched = 0
    const possible: string[] = []
    for (const s of sources) {
      if (s.match.kind === "none") unmatched++
      else if (s.match.kind === "possible")
        possible.push(`${s.label} ~ ${s.match.note.name} (${s.match.why})`)
      else if (!s.date) undated++
      else {
        const prev = dates.get(s.match.note)
        if (!prev || s.date > prev) dates.set(s.match.note, s.date)
      }
    }
    let changed = 0
    let alreadySet = 0
    for (const [note, date] of dates) {
      if (String(note.fm[field] ?? "").trim()) {
        alreadySet++
        continue
      }
      changed++
      if (write) {
        const raw = fs.readFileSync(note.path, "utf8")
        fs.writeFileSync(note.path, insertFrontmatter(raw, [[field, date]]))
      } else if (changed <= 5) console.log(`  ${note.name} → ${field}: ${date}`)
    }
    console.log(
      `${kind}: ${write ? "updated" : "would update"} ${changed} · ${alreadySet} already set · ` +
        `${undated} ${skipped} · ${unmatched} not on the site`,
    )
    if (possible.length)
      console.log(
        `  Possible matches, not written (link them to include):\n  - ${possible.join("\n  - ")}`,
      )
  }

  const lbFile = latestCsv(path.join(IMPORTS, "letterboxd"))
  if (lbFile) {
    const notes = loadNotes(NOTE_DIRS.movies)
    const films = readLetterboxd(lbFile)
    run(
      "movies",
      "lastWatched",
      films.map((f) => ({
        label: `${f.name} (${f.year})`,
        date: watchDate(f.logged),
        match: matchFilm(f, notes),
      })),
      `catch-up logs (on or before ${BACKLOG_END}, or ${[...EXCLUDED_LOG_DATES].join(", ")})`,
    )
  }
  const sgFile = latestCsv(path.join(IMPORTS, "storygraph"))
  if (sgFile) {
    const notes = loadNotes(NOTE_DIRS.books)
    const books = readStoryGraph(sgFile, bookKey)
    run(
      "books",
      "lastRead",
      books.map((b) => ({
        label: b.title,
        date: readDate(b.lastRead),
        match: matchBook(b, notes),
      })),
      `without a usable Last Date Read (blank or ${[...STORYGRAPH_SETUP_DATES].join(", ")})`,
    )
  }
  if (!lbFile && !sgFile)
    throw new Error("No CSVs found in imports/letterboxd/ or imports/storygraph/.")
  if (!write) console.log("Dry run; add --write to apply.")
}

// ---------------------------------------------------------------- main

const [command, ...args] = process.argv.slice(2)
const commands: Record<string, () => unknown> = {
  diff,
  stage,
  finish,
  "backfill-country": () => backfillCountry(args.includes("--write")),
  "backfill-dates": () => backfillDates(args.includes("--write")),
}

if (!commands[command]) {
  console.error(`Usage: tsx scripts/mediadb/cli.ts <${Object.keys(commands).join("|")}>`)
  process.exit(1)
}
Promise.resolve(commands[command]()).catch((e) => {
  console.error((e as Error).message)
  process.exit(1)
})
