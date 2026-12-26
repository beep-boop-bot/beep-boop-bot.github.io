import flatpickr from "flatpickr"

type Entry = { t: string; h: string; c: string; d0?: string; d1?: string; x?: 1 }
type Data = {
  categories: { key: string; label: string }[]
  dates?: [string, string]
  exempt: string[]
  countries: Record<string, { name: string; a2: string; entries: Entry[] }>
}
type FilterState = "any" | "has" | "lacks"

const TOOLTIP_TITLES = 8

const level = (n: number) => (n === 0 ? 0 : n === 1 ? 1 : n <= 3 ? 2 : n <= 9 ? 3 : 4)

const flag = (a2: string) =>
  /^[A-Z]{2}$/.test(a2)
    ? String.fromCodePoint(...[...a2].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
    : ""

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: { class?: string; text?: string; href?: string } = {},
  children: Node[] = [],
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (props.class) node.className = props.class
  if (props.text !== undefined) node.textContent = props.text
  if (props.href !== undefined) (node as HTMLAnchorElement).href = props.href
  for (const child of children) node.appendChild(child)
  return node
}

document.addEventListener("nav", () => {
  const root = document.querySelector<HTMLElement>(".media-map")
  if (!root) return

  const data = JSON.parse(root.querySelector(".media-map-data")?.textContent ?? "{}") as Data
  const svg = root.querySelector<SVGSVGElement>(".media-map-canvas svg")!
  const canvas = root.querySelector<HTMLElement>(".media-map-canvas")!
  const tooltip = root.querySelector<HTMLElement>(".media-map-tooltip")!
  const panel = root.querySelector<HTMLElement>(".media-map-panel")!
  const status = root.querySelector<HTMLElement>(".media-map-status")!
  const panelHint = panel.innerHTML
  const labels = Object.fromEntries(data.categories.map((c) => [c.key, c.label]))

  const shapesByIso = new Map<string, SVGElement[]>()
  for (const shape of root.querySelectorAll<SVGElement>("[data-iso]")) {
    const iso = shape.dataset.iso!
    shapesByIso.set(iso, [...(shapesByIso.get(iso) ?? []), shape])
  }

  // ---- date range: entries whose [d0, d1] span overlaps [from, to]; exempt ones always show ----
  const rangeInput = root.querySelector<HTMLInputElement>(".media-map-range")!
  const rangeClear = root.querySelector<HTMLButtonElement>(".media-map-range-clear")!
  let from = ""
  let to = ""
  const ranged = () => from !== "" || to !== ""
  const inRange = (e: Entry) => {
    if (!ranged() || e.x) return true
    if (!e.d0 || !e.d1) return false
    return (!to || e.d0 <= to) && (!from || e.d1 >= from)
  }
  const entriesOf = (iso: string) => (data.countries[iso]?.entries ?? []).filter(inRange)

  const countsFor = (iso: string): Record<string, number> => {
    const counts: Record<string, number> = {}
    for (const e of entriesOf(iso)) counts[e.c] = (counts[e.c] ?? 0) + 1
    return counts
  }
  let counts = new Map<string, Record<string, number>>()
  const recount = () => {
    counts = new Map([...shapesByIso.keys()].map((iso) => [iso, countsFor(iso)]))
  }

  // entries without a date (counted once even if they list several countries)
  const undated = new Set(
    Object.values(data.countries).flatMap((c) =>
      c.entries.filter((e) => !e.x && !e.d0).map((e) => e.h),
    ),
  ).size
  // countries (not territories) that make up the "of Y" total
  const counted = new Set(
    [...root.querySelectorAll<SVGElement>("[data-counted]")].map((s) => s.dataset.iso!),
  )
  const nameOf = (iso: string) =>
    data.countries[iso]?.name ?? shapesByIso.get(iso)?.[0]?.dataset.name ?? iso

  const filters = new Map<string, FilterState>(data.categories.map((c) => [c.key, "any"]))
  let pinned: string | undefined

  // ---- URL hash state: #f=food:has,movies:lacks&country=428 ----
  const readHash = () => {
    const params = new URLSearchParams(window.location.hash.slice(1))
    for (const key of filters.keys()) filters.set(key, "any")
    for (const part of (params.get("f") ?? "").split(",")) {
      const [cat, state] = part.split(":")
      if (filters.has(cat) && (state === "has" || state === "lacks")) filters.set(cat, state)
    }
    const country = params.get("country") ?? undefined
    pinned = country && shapesByIso.has(country) ? country : undefined
    const isDate = (v: string | null) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : "")
    from = isDate(params.get("from"))
    to = isDate(params.get("to"))
    syncPicker()
    recount()
  }
  const writeHash = () => {
    const params = new URLSearchParams()
    const f = [...filters].filter(([, s]) => s !== "any").map(([c, s]) => `${c}:${s}`)
    if (f.length) params.set("f", f.join(","))
    if (from) params.set("from", from)
    if (to) params.set("to", to)
    if (pinned) params.set("country", pinned)
    const hash = params.toString().replace(/%3A/g, ":").replace(/%2C/g, ",")
    const url = window.location.pathname + window.location.search + (hash ? "#" + hash : "")
    history.replaceState(history.state, "", url)
  }

  // ---- coloring ----
  const matches = (iso: string) => {
    const c = counts.get(iso) ?? {}
    for (const [cat, state] of filters) {
      if (state === "has" && !c[cat]) return false
      if (state === "lacks" && c[cat]) return false
    }
    return true
  }

  const paint = () => {
    const active = [...filters.values()].some((s) => s !== "any")
    let matched = 0
    for (const [iso, shapes] of shapesByIso) {
      const total = entriesOf(iso).length
      const isMatch = active && matches(iso)
      if (counted.has(iso) && (active ? isMatch : total > 0)) matched++
      for (const shape of shapes) {
        shape.classList.remove("lvl-1", "lvl-2", "lvl-3", "lvl-4", "match", "dim")
        if (active) shape.classList.add(isMatch ? "match" : "dim")
        else if (level(total)) shape.classList.add(`lvl-${level(total)}`)
        shape.classList.toggle("pinned", iso === pinned)
      }
    }
    for (const button of root.querySelectorAll<HTMLButtonElement>("button[data-cat]")) {
      const pressed = filters.get(button.dataset.cat!) === button.dataset.state
      button.setAttribute("aria-pressed", String(pressed))
    }
    const verb = active ? (matched === 1 ? "matches" : "match") : "have entries"
    const notes: string[] = []
    if (ranged()) {
      if (undated) notes.push(`${undated} undated ${undated === 1 ? "entry" : "entries"} hidden`)
      if (data.exempt.length) notes.push(`${data.exempt.join(" and ")} aren't date-filtered`)
    }
    status.replaceChildren(
      el("strong", { text: String(matched) }),
      ` of ${counted.size} countries ${verb}`,
      ...(notes.length
        ? [el("span", { class: "media-map-status-note", text: ` · ${notes.join(" · ")}` })]
        : []),
    )
  }

  // ---- tooltip & panel ----
  const highlight = (iso: string | undefined) => {
    for (const shape of root.querySelectorAll<SVGElement>(".country.hovered")) {
      shape.classList.remove("hovered")
    }
    if (iso) for (const shape of shapesByIso.get(iso) ?? []) shape.classList.add("hovered")
  }

  const summary = (iso: string) => {
    const c = counts.get(iso) ?? {}
    const parts = data.categories
      .filter((cat) => c[cat.key])
      .map((cat) => `${c[cat.key]} ${cat.label}`)
    if (parts.length) return parts.join(" · ")
    return ranged() && data.countries[iso] ? "No entries in this date range" : "No entries yet"
  }

  const showTooltip = (iso: string, x: number, y: number) => {
    const country = data.countries[iso]
    const children: Node[] = [
      el("strong", { text: `${flag(country?.a2 ?? "")} ${nameOf(iso)}`.trim() }),
      el("span", { class: "media-map-tooltip-summary", text: summary(iso) }),
    ]
    const entries = entriesOf(iso)
    if (entries.length) {
      const list = el(
        "ul",
        {},
        entries.slice(0, TOOLTIP_TITLES).map((e) => el("li", { text: e.t })),
      )
      if (entries.length > TOOLTIP_TITLES) {
        list.appendChild(
          el("li", { class: "more", text: `+${entries.length - TOOLTIP_TITLES} more` }),
        )
      }
      children.push(list)
    }
    tooltip.replaceChildren(...children)
    tooltip.hidden = false
    const bounds = canvas.getBoundingClientRect()
    const left = x - bounds.left + 14
    const top = y - bounds.top + 14
    const maxLeft = bounds.width - tooltip.offsetWidth - 4
    tooltip.style.left = `${Math.max(4, left > maxLeft ? x - bounds.left - tooltip.offsetWidth - 14 : left)}px`
    tooltip.style.top = `${top}px`
  }
  const hideTooltip = () => {
    tooltip.hidden = true
  }

  const renderPanel = () => {
    if (!pinned) {
      panel.innerHTML = panelHint
      panel.classList.remove("active")
      return
    }
    const iso = pinned
    const country = data.countries[iso]
    const close = el("button", { class: "media-map-close", text: "×" })
    close.type = "button"
    close.setAttribute("aria-label", "Unpin country")
    close.addEventListener("click", () => pin(undefined))

    const children: Node[] = [
      el("div", { class: "media-map-panel-header" }, [
        el("h3", { text: `${flag(country?.a2 ?? "")} ${nameOf(iso)}`.trim() }),
        close,
      ]),
    ]
    const entries = entriesOf(iso)
    if (!entries.length)
      children.push(
        el("p", {
          class: "media-map-hint",
          text:
            ranged() && country?.entries.length
              ? "No entries in this date range."
              : "No entries yet.",
        }),
      )
    for (const cat of data.categories) {
      const inCat = entries.filter((e) => e.c === cat.key)
      if (!inCat.length) continue
      children.push(
        el("h4", { text: `${labels[cat.key]} (${inCat.length})` }),
        el(
          "ul",
          {},
          inCat.map((e) => el("li", {}, [el("a", { class: "internal", href: e.h, text: e.t })])),
        ),
      )
    }
    panel.replaceChildren(...children)
    panel.classList.add("active")
  }

  const pin = (iso: string | undefined) => {
    pinned = iso
    renderPanel()
    paint()
    writeHash()
  }

  // ---- events ----
  const isoOf = (target: EventTarget | null) =>
    target instanceof Element
      ? (target.closest<SVGElement>("[data-iso]")?.dataset.iso ?? undefined)
      : undefined

  const onPointerMove = (e: PointerEvent) => {
    const iso = isoOf(e.target)
    highlight(iso)
    if (iso && e.pointerType !== "touch") showTooltip(iso, e.clientX, e.clientY)
    else hideTooltip()
  }
  const onPointerLeave = () => {
    highlight(undefined)
    hideTooltip()
  }
  const onClick = (e: MouseEvent) => {
    const iso = isoOf(e.target)
    pin(iso && iso !== pinned ? iso : undefined)
    if (iso) hideTooltip()
  }
  const onKeyDown = (e: KeyboardEvent) => {
    const iso = isoOf(e.target)
    if (iso && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault()
      pin(iso)
    }
  }
  const onFocusIn = (e: FocusEvent) => {
    const iso = isoOf(e.target)
    if (!iso) return
    highlight(iso)
    const box = (e.target as Element).getBoundingClientRect()
    showTooltip(iso, box.left + box.width / 2, box.top + box.height / 2)
  }
  const onDocKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && pinned) pin(undefined)
  }
  const onFilterClick = (e: MouseEvent) => {
    const button = (e.target as Element).closest<HTMLButtonElement>("button")
    if (!button) return
    if (button.dataset.cat) {
      filters.set(button.dataset.cat, button.dataset.state as FilterState)
    } else if (button.dataset.preset === "none") {
      for (const key of filters.keys()) filters.set(key, "lacks")
    } else if (button.dataset.preset === "clear") {
      for (const key of filters.keys()) filters.set(key, "any")
      from = to = ""
      syncPicker()
      recount()
      renderPanel()
    } else if (button.dataset.preset === "dates") {
      from = to = ""
      syncPicker()
      recount()
      renderPanel()
    } else return
    paint()
    writeHash()
  }

  // ---- date range picker (flatpickr, range mode) ----
  const iso = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
  const picker = flatpickr(rangeInput, {
    mode: "range",
    dateFormat: "Y-m-d",
    locale: { rangeSeparator: " – " },
    minDate: rangeInput.dataset.min,
    maxDate: rangeInput.dataset.max,
    // apply once the range is chosen (a single click picks one day)
    onClose: (dates) => {
      const next = dates.map(iso)
      const [f, t] = [next[0] ?? "", next[1] ?? next[0] ?? ""]
      if (f === from && t === to) return
      from = f
      to = t
      onDateChange()
    },
  })
  const syncPicker = () => {
    if (from || to) picker.setDate([from || to, to || from], false)
    else picker.clear(false)
    rangeClear.hidden = !(from || to)
  }
  const onDateChange = () => {
    rangeClear.hidden = !ranged()
    recount()
    renderPanel()
    paint()
    writeHash()
  }
  const onHashChange = () => {
    readHash()
    renderPanel()
    paint()
  }

  const filterBar = root.querySelector<HTMLElement>(".media-map-filters")!
  svg.addEventListener("pointermove", onPointerMove)
  svg.addEventListener("pointerleave", onPointerLeave)
  svg.addEventListener("click", onClick)
  svg.addEventListener("keydown", onKeyDown)
  svg.addEventListener("focusin", onFocusIn)
  svg.addEventListener("focusout", onPointerLeave)
  filterBar.addEventListener("click", onFilterClick)
  document.addEventListener("keydown", onDocKeyDown)
  window.addEventListener("hashchange", onHashChange)
  window.addCleanup(() => {
    svg.removeEventListener("pointermove", onPointerMove)
    svg.removeEventListener("pointerleave", onPointerLeave)
    svg.removeEventListener("click", onClick)
    svg.removeEventListener("keydown", onKeyDown)
    svg.removeEventListener("focusin", onFocusIn)
    svg.removeEventListener("focusout", onPointerLeave)
    filterBar.removeEventListener("click", onFilterClick)
    picker.destroy()
    document.removeEventListener("keydown", onDocKeyDown)
    window.removeEventListener("hashchange", onHashChange)
  })

  readHash()
  renderPanel()
  paint()
})
