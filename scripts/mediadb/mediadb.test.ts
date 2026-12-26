import test, { describe } from "node:test"
import assert from "node:assert"
import {
  Note,
  bookKey,
  insertFrontmatter,
  mainTitle,
  matchBook,
  matchFilm,
  normalize,
  sameWork,
  similarTitles,
} from "./notes"
import { parseReview, renderReview } from "./review"
import { mapCountries, sameIsbn } from "./resolve"
import { isoDate, readDate, watchDate } from "./csv"
import { dateRange, entryDateRange } from "../../quartz/util/mediadb"

const note = (name: string, fm: Record<string, unknown>): Note => ({
  path: `content/mediadb/x/${name}.md`,
  name,
  fm,
})

describe("normalize", () => {
  test("strips accents, punctuation, case and leading articles", () => {
    assert.strictEqual(normalize("The Æon Flux!"), "æon flux")
    assert.strictEqual(normalize("Amélie"), "amelie")
    assert.strictEqual(normalize("Crouching Tiger, Hidden Dragon"), "crouching tiger hidden dragon")
    assert.strictEqual(normalize("Fast & Furious"), "fast and furious")
    assert.strictEqual(normalize("Schindler’s List"), "schindlers list")
    assert.strictEqual(normalize("ʼOromāy"), normalize("Oromay"))
  })
  test("mainTitle drops subtitles", () => {
    assert.strictEqual(
      mainTitle("Guns, Germs, and Steel: The Fates of Human Societies"),
      "Guns, Germs, and Steel",
    )
  })
  test("bookKey uses main title and first author's surname", () => {
    assert.strictEqual(bookKey("Things Fall Apart", ["Chinua Achebe"]), "things fall apart|achebe")
  })
})

test("similarTitles compares significant words", () => {
  assert.ok(
    similarTitles(
      normalize("Star Wars: The Force Awakens"),
      normalize("Star Wars: Episode VII - The Force Awakens"),
    ),
  )
  assert.ok(similarTitles(normalize("Dune"), normalize("Dune: Part One")) === false) // one short word isn't enough
  assert.ok(!similarTitles(normalize("Red Harvest"), normalize("Harvest Moon")))
})

test("sameWork ignores series parentheticals but not different books", () => {
  assert.ok(sameWork("The Dark Forest", "The Dark Forest (The Three-Body Problem Series Book 2)"))
  assert.ok(
    !sameWork("The Three-Body Problem", "The Dark Forest (The Three-Body Problem Series Book 2)"),
  )
})

describe("matchFilm", () => {
  const notes = [
    note("Heat (1995)", { title: "Heat", year: 1995 }),
    note("Sen to Chihiro (2001)", {
      title: "Sen to Chihiro no Kamikakushi",
      englishTitle: "Spirited Away",
      year: "2001",
    }),
    note("Linked (2010)", { title: "Whatever", year: 2010, letterboxd: "https://boxd.it/abc" }),
  ]
  test("exact title + year", () => {
    assert.strictEqual(matchFilm({ name: "Heat", year: "1995", uri: "u" }, notes).kind, "exact")
  })
  test("englishTitle counts", () => {
    assert.strictEqual(
      matchFilm({ name: "Spirited Away", year: "2001", uri: "u" }, notes).kind,
      "exact",
    )
  })
  test("year off by one is only possible", () => {
    assert.strictEqual(matchFilm({ name: "Heat", year: "1996", uri: "u" }, notes).kind, "possible")
  })
  test("stored letterboxd link wins", () => {
    assert.strictEqual(
      matchFilm({ name: "Other", year: "1900", uri: "https://boxd.it/abc" }, notes).kind,
      "linked",
    )
  })
  test("unknown film", () => {
    assert.strictEqual(matchFilm({ name: "Ran", year: "1985", uri: "u" }, notes).kind, "none")
  })
})

describe("matchBook", () => {
  const notes = [note("Animal Farm (1945)", { title: "Animal Farm", author: ["George Orwell"] })]
  test("title + surname", () => {
    assert.strictEqual(
      matchBook(
        { key: "sg:1", title: "Animal Farm: A Fairy Story", authors: ["George Orwell"] },
        notes,
      ).kind,
      "exact",
    )
  })
  test("same title, other author is possible", () => {
    assert.strictEqual(
      matchBook({ key: "sg:1", title: "Animal Farm", authors: ["Someone Else"] }, notes).kind,
      "possible",
    )
  })
})

describe("insertFrontmatter", () => {
  const raw = "---\ntype: movie\ntitle: Heat\ncountry:\nwatched: false\n---\n\nbody\n"
  test("fills an empty key in place and appends new keys, leaving the rest untouched", () => {
    const out = insertFrontmatter(raw, [
      ["country", ["United States"]],
      ["letterboxd", "https://boxd.it/x"],
    ])
    assert.strictEqual(
      out,
      '---\ntype: movie\ntitle: Heat\ncountry:\n  - "United States"\nwatched: false\nletterboxd: "https://boxd.it/x"\n---\n\nbody\n',
    )
  })
  test("never overwrites a key with a value", () => {
    const out = insertFrontmatter("---\ncountry:\n  - Japan\n---\n", [["country", ["France"]]])
    assert.strictEqual(out, "---\ncountry:\n  - Japan\n---\n")
  })
})

test("mapCountries maps OMDb names and reports defunct ones", () => {
  assert.deepStrictEqual(mapCountries("United States, UK, West Germany, Soviet Union"), {
    known: ["United States", "United Kingdom", "Germany"],
    unknown: ["Soviet Union"],
  })
})

test("review round-trips through render and parse", () => {
  const text = renderReview({
    date: "2026-12-14",
    sources: { letterboxd: "imports/letterboxd/x.csv" },
    adds: [
      {
        kind: "movies",
        key: "lb:https://boxd.it/1",
        title: "Parasite",
        year: "2019",
        candidates: [
          {
            id: "tt6751668",
            title: "Parasite",
            year: "2019",
            url: "u",
            countries: ["South Korea"],
            unmapped: [],
          },
        ],
        warnings: [],
        country: ["South Korea"],
      },
      {
        kind: "movies",
        key: "lb:https://boxd.it/2",
        title: "Ran",
        year: "1985",
        candidates: [
          {
            id: "tt1",
            title: "Ran",
            year: "1985",
            url: "u",
            countries: ["Japan", "France"],
            unmapped: [],
          },
          { id: "tt2", title: "Ran", year: "1986", url: "u", countries: [], unmapped: [] },
        ],
        warnings: ["pick a candidate below"],
        country: [],
      },
    ],
    possible: [],
    missingCountry: [
      { noteName: "Animal Farm (1945)", notePath: "content/mediadb/books/Animal Farm (1945).md" },
    ],
    notInCsv: [],
    stats: [],
  })
  // simulate the user's edits in Obsidian
  const edited = text
    .replace("- [ ] **Parasite**", "- [x] **Parasite**")
    .replace("- [ ] **Ran**", "- [x] **Ran**")
    .replace("  - [ ] [tt1]", "  - [x] [tt1]")
    .replace(
      "[[Animal Farm (1945)]] · country:: ",
      "[[Animal Farm (1945)]] · country:: United Kingdom",
    )
  const items = parseReview(edited)
  assert.strictEqual(items.length, 3)
  assert.strictEqual(items[0].state, "x")
  assert.deepStrictEqual(items[0].meta, {
    t: "add",
    k: "movies",
    key: "lb:https://boxd.it/1",
    title: "Parasite",
    year: "2019",
    id: "tt6751668",
    countries: ["South Korea"],
  })
  assert.strictEqual(items[0].fields.country, "South Korea")
  assert.strictEqual(items[1].children.length, 2)
  assert.strictEqual(items[1].children[0].state, "x")
  assert.strictEqual(items[2].fields.country, "United Kingdom")
})

test("sameIsbn matches ISBN-10 and ISBN-13 forms", () => {
  assert.ok(sameIsbn("059035342X", "9780590353427"))
  assert.ok(!sameIsbn("059035342X", "9780000000002"))
})

describe("backfill dates", () => {
  test("isoDate normalizes StoryGraph and ISO dates", () => {
    assert.strictEqual(isoDate("2026/01/08"), "2026-01-08")
    assert.strictEqual(isoDate("2026-1-8"), "2026-01-08")
    assert.strictEqual(isoDate(""), undefined)
    assert.strictEqual(isoDate("01/08/2026"), undefined)
  })
  test("readDate turns StoryGraph's Jan 1 placeholders into a bare year", () => {
    assert.strictEqual(readDate("2014/01/01"), "2014")
    assert.strictEqual(readDate("2026/01/08"), "2026-01-08")
    assert.strictEqual(readDate(""), undefined)
    assert.strictEqual(readDate("2023/04/30"), undefined)
  })
  test("watchDate skips the Letterboxd backlog and catch-up batches", () => {
    assert.strictEqual(watchDate("2023-05-01"), undefined)
    assert.strictEqual(watchDate("2023-05-02"), undefined)
    assert.strictEqual(watchDate("2026-10-11"), undefined)
    assert.strictEqual(watchDate("2023-05-14"), "2023-05-14")
    assert.strictEqual(watchDate(""), undefined)
  })
})

describe("entry date ranges", () => {
  test("dateRange handles dates, slashes, US dates and bare years", () => {
    assert.deepStrictEqual(dateRange("2026-07-24"), ["2026-07-24", "2026-07-24"])
    assert.deepStrictEqual(dateRange("2026/7/4"), ["2026-07-04", "2026-07-04"])
    assert.deepStrictEqual(dateRange("04/10/1957"), ["1957-04-10", "1957-04-10"])
    assert.deepStrictEqual(dateRange(2024), ["2024-01-01", "2024-12-31"])
    assert.strictEqual(dateRange(""), undefined)
    assert.strictEqual(dateRange("unknown"), undefined)
  })
  test("entryDateRange picks each category's field; series and manga are exempt", () => {
    assert.deepStrictEqual(entryDateRange("food", { first_eaten: "2026-04-04" }), [
      "2026-04-04",
      "2026-04-04",
    ])
    assert.deepStrictEqual(entryDateRange("music", { first_listened: 2025 }), [
      "2025-01-01",
      "2025-12-31",
    ])
    assert.strictEqual(entryDateRange("movies", { lastWatched: "" }), undefined)
    assert.strictEqual(entryDateRange("series", {}), "exempt")
    assert.strictEqual(entryDateRange("manga", { lastWatched: "2020-01-01" }), "exempt")
  })
})
