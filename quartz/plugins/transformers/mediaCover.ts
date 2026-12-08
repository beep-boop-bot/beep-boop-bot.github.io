import path from "path"
import { Element, Root, RootContent } from "hast"
import { QuartzTransformerPlugin } from "../types"
import isAbsoluteUrl from "is-absolute-url"
import { isMediaEntry } from "../../util/mediadb"

type Parent = Root | Element

/** Depth-first search for the first <img>, returning it with its ancestor chain */
function findFirstImg(node: Parent, ancestors: Parent[] = []): [Element, Parent[]] | undefined {
  for (const child of node.children as RootContent[]) {
    if (child.type !== "element") continue
    if (child.tagName === "img") return [child, [...ancestors, node]]
    const found = findFirstImg(child, [...ancestors, node])
    if (found) return found
  }
  return undefined
}

const isBlank = (n: RootContent) => n.type === "text" && n.value.trim() === ""

/**
 * Uses the first image pasted into a Media DB note's body as its cover.
 * The image is recorded on `file.data.mediaCover` (a site-absolute path, or an absolute URL)
 * and removed from the body so the entry page doesn't show it twice.
 * Must run after CrawlLinks, which rewrites `src` relative to the page.
 */
export const MediaCover: QuartzTransformerPlugin = () => ({
  name: "MediaCover",
  htmlPlugins() {
    return [
      () => (tree: Root, file) => {
        const slug = file.data.slug
        if (!slug || !isMediaEntry(slug)) return

        const found = findFirstImg(tree)
        if (!found) return
        const [img, ancestors] = found
        const src = img.properties?.src
        if (typeof src !== "string" || src === "") return

        file.data.mediaCover = isAbsoluteUrl(src, { httpOnly: false })
          ? src
          : path.posix.normalize(path.posix.join(path.posix.dirname(slug), src))

        // remove the image, then any wrappers (e.g. <p>) it leaves empty
        let target: RootContent = img
        for (let i = ancestors.length - 1; i >= 0; i--) {
          const parent = ancestors[i]
          parent.children = (parent.children as RootContent[]).filter(
            (c) => c !== target,
          ) as Parent["children"]
          const empty = (parent.children as RootContent[]).every(isBlank)
          if (parent.type === "root" || !empty) break
          target = parent
        }
        if ((tree.children as RootContent[]).every(isBlank)) tree.children = []
      },
    ]
  },
})

declare module "vfile" {
  interface DataMap {
    mediaCover: string
  }
}
