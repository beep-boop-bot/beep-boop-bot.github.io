// Media DB writes a Cover Art Archive / OMDb image URL whether or not artwork exists there,
// so some covers 404. Swap any cover that fails to load for the same placeholder used when an
// entry has no image at all, instead of showing the browser's broken-image icon.

const COVERS = ".media-entry-cover img, .media-card-cover img"

function useFallback(img: HTMLImageElement) {
  const placeholder = document.createElement("div")
  placeholder.className = "media-cover-placeholder"
  placeholder.setAttribute("aria-hidden", "true")
  img.replaceWith(placeholder)
}

document.addEventListener("nav", () => {
  for (const img of document.querySelectorAll<HTMLImageElement>(COVERS)) {
    // already failed before this script ran (complete, but nothing decoded)
    if (img.complete && img.naturalWidth === 0) {
      useFallback(img)
      continue
    }
    // lazy-loaded covers further down the page fail later
    const onError = () => useFallback(img)
    img.addEventListener("error", onError, { once: true })
    window.addCleanup(() => img.removeEventListener("error", onError))
  }
})
