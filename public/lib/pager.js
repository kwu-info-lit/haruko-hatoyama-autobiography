// Paginates one section at a time using CSS multi-column layout.
//
// The content element is a multicol container whose column size equals the
// page size, so the browser's own fragmentation decides page breaks and a
// line is never cut in half. Overflow columns are stacked along the inline
// axis — downwards for vertical-rl, rightwards for horizontal-tb — and a page
// is shown by translating the content by `page * step` inside a clipping
// viewport. The gap between columns doubles as the page margin.
//
// Reading positions are stored as anchors { block, offset }: the index of a
// leaf text block (see getBlocks) and a character offset in its textContent.
// Anchors survive relayouts (font size, window size, writing mode).

import { getBlocks } from './epub.js'

const isHidden = node => Boolean(node.parentElement?.closest('rt, rp'))
const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

export class Pager extends EventTarget {
    stage
    viewport
    content
    book
    vertical = true
    section = -1
    page = 0
    pages = 1
    isCover = false

    #geometry
    #blocks = []
    #allNodeCache = new Map()
    #visibleNodeCache = new Map()
    #anchor = null // position to keep across relayouts; null = derive from page
    #end
    #range = document.createRange()
    #navToken = 0
    #activeRender = null
    #turnAnim = null

    constructor({ stage, viewport, content, book }) {
        super()
        Object.assign(this, { stage, viewport, content, book })
        // Browser find-in-page or focus can scroll a clipping box; undo it.
        viewport.addEventListener('scroll', () => viewport.scrollTo(0, 0))
    }

    get atStart() {
        return this.section <= 0 && this.page <= 0
    }

    get atEnd() {
        return this.section >= this.book.spine.length - 1 && this.page >= this.pages - 1
    }

    // ---- navigation -------------------------------------------------------

    async display(section, target = { page: 0 }, { animate = 0 } = {}) {
        section = Math.max(0, Math.min(section, this.book.spine.length - 1))
        const token = ++this.#navToken
        if (this.#activeRender?.section === section) {
            const ok = await this.#activeRender.promise
            if (!ok || token !== this.#navToken) return false
        } else if (section !== this.section || this.#activeRender) {
            const ok = await this.#startRender(section)
            if (!ok || token !== this.#navToken) return false
        }
        this.#goTo(target, { animate })
        return true
    }

    async next() {
        if (this.page < this.pages - 1) {
            this.#setPage(this.page + 1, null, { animate: 1 })
            return true
        }
        if (this.section < this.book.spine.length - 1)
            return this.display(this.section + 1, { page: 0 }, { animate: 1 })
        this.#pulseBoundary(1)
        return false
    }

    async prev() {
        if (this.page > 0) {
            this.#setPage(this.page - 1, null, { animate: -1 })
            return true
        }
        if (this.section > 0)
            return this.display(this.section - 1, { page: 'last' }, { animate: -1 })
        this.#pulseBoundary(-1)
        return false
    }

    // Re-measure after a change of viewport size, typography or writing mode.
    // The anchor is taken from the old layout before anything changes.
    // Callers that change styles first should pass the anchor they read earlier.
    relayout({ vertical = this.vertical, anchor = null } = {}) {
        if (this.section < 0) {
            this.vertical = vertical
            return
        }
        anchor ??= this.currentAnchor()
        this.vertical = vertical
        this.#applyGeometry()
        this.#measure()
        this.#goTo(anchor ? { anchor } : { page: 0 })
    }

    // ---- rendering --------------------------------------------------------

    #startRender(section) {
        const render = { section, promise: null }
        this.#activeRender = render
        render.promise = (async () => {
            try {
                const { fragment, lang, isCover } = await this.book.renderSection(section)
                if (this.#activeRender !== render) return false

                this.content.style.visibility = 'hidden'
                this.content.replaceChildren(fragment)
                this.content.lang = lang ?? ''
                this.isCover = isCover
                this.content.classList.toggle('is-cover', isCover)
                this.#end = document.createElement('div')
                this.#end.className = 'pager-end'
                this.#end.setAttribute('aria-hidden', 'true')
                this.content.append(this.#end)

                this.#blocks = getBlocks(this.content)
                this.#allNodeCache.clear()
                this.#visibleNodeCache.clear()

                await Promise.all(Array.from(this.content.querySelectorAll('img'), img => img.decode().catch(() => {})))
                if (this.#activeRender !== render) return false

                this.section = section
                this.#applyGeometry()
                this.#measure()
                this.content.style.visibility = ''
                return true
            } finally {
                if (this.#activeRender === render) this.#activeRender = null
            }
        })()
        return render.promise
    }

    #computeGeometry() {
        const W = this.stage.clientWidth
        const H = this.stage.clientHeight
        const compact = W < 640 || H < 560

        if (this.isCover) {
            const mx = compact ? 24 : 48
            const my = compact ? 44 : 56
            const cw = Math.max(100, W - 2 * mx)
            const ch = Math.max(100, H - 2 * my)
            return {
                vx: mx, vy: my, vw: cw, vh: ch,
                cx: 0, cy: 0, cw, ch, column: cw, gap: 0, step: W,
                pageLeft: mx, pageRight: mx, pageTop: my, pageBottom: my,
            }
        }

        const cs = getComputedStyle(this.content)
        const fontSize = parseFloat(cs.fontSize) || 18
        const lineHeight = parseFloat(cs.lineHeight) || fontSize * 1.95
        const minMy = compact ? 48 : 68

        if (this.vertical) {
            // Balance column length (~38 chars) and line count (~19 lines) so wide
            // desktop viewports feel like a printed Japanese book rather than a wall of text.
            const maxCh = Math.round(fontSize * (compact ? 42 : 38))
            const maxMy = compact ? 68 : 148
            const my = Math.min(maxMy, Math.max(minMy, Math.floor((H - maxCh) / 2)))
            const ch = Math.max(120, H - 2 * my)

            const maxCw = Math.min(920, Math.max(620, Math.round(lineHeight * 19)))
            const minMx = compact ? 20 : 52
            const mx = Math.round(Math.max(minMx, (W - maxCw) / 2))
            const cw = Math.max(120, W - 2 * mx)

            return {
                vx: mx, vy: 0, vw: cw, vh: H,
                cx: 0, cy: my, cw, ch,
                column: ch, gap: 2 * my, step: ch + 2 * my,
                pageLeft: mx, pageRight: W - mx - cw, pageTop: my, pageBottom: H - my - ch,
            }
        }

        const maxLine = Math.round(fontSize * 38)
        const minMx = compact ? 20 : 52
        const mx = Math.round(Math.max(minMx, (W - maxLine) / 2))
        const cw = Math.max(120, W - 2 * mx)

        const maxCh = Math.round(lineHeight * 22)
        const maxMy = compact ? 68 : 140
        const my = Math.min(maxMy, Math.max(minMy, Math.floor((H - maxCh) / 2)))
        const ch = Math.max(120, H - 2 * my)

        return {
            vx: 0, vy: my, vw: W, vh: ch,
            cx: mx, cy: 0, cw, ch,
            column: cw, gap: 2 * mx, step: cw + 2 * mx,
            pageLeft: mx, pageRight: W - mx - cw, pageTop: my, pageBottom: H - my - ch,
        }
    }

    #applyGeometry() {
        const g = this.#geometry = this.#computeGeometry()
        Object.assign(this.viewport.style, {
            left: `${g.vx}px`, top: `${g.vy}px`, width: `${g.vw}px`, height: `${g.vh}px`,
        })
        Object.assign(this.content.style, {
            left: `${g.cx}px`, top: `${g.cy}px`, width: `${g.cw}px`, height: `${g.ch}px`,
            columnWidth: this.isCover ? '' : `${g.column}px`,
            columnGap: this.isCover ? '' : `${g.gap}px`,
        })
        this.content.style.setProperty('--page-width', `${g.cw}px`)
        this.content.style.setProperty('--page-height', `${g.ch}px`)
        this.content.classList.toggle('vertical', this.vertical)

        // Expose frame insets so running head and folio stay tied to the text block.
        this.stage.style.setProperty('--frame-top', `${g.pageTop}px`)
        this.stage.style.setProperty('--frame-bottom', `${g.pageBottom}px`)
        this.stage.style.setProperty('--frame-left', `${g.pageLeft}px`)
        this.stage.style.setProperty('--frame-right', `${g.pageRight}px`)
    }

    #measure() {
        if (this.isCover) {
            this.pages = 1
            return
        }
        // Reset transform before measuring so compositor rounding cannot skew column indices.
        this.content.style.transform = 'none'
        const endPage = this.#pageOfRect(this.#end.getClientRects()[0])
        const contentLastPage = this.#lastContentPage()
        // If the trailing sentinel overflows alone onto a blank column, ignore that empty page.
        const maxPage = contentLastPage !== null
            ? (endPage !== null ? Math.min(endPage, contentLastPage) : contentLastPage)
            : (endPage ?? 0)
        this.pages = Math.max(1, maxPage + 1)
    }

    #lastContentPage() {
        for (let i = this.#blocks.length - 1; i >= 0; i--) {
            const p = this.#blockEndPage(i)
            if (p !== null) return p
        }
        return null
    }

    #goTo(target, { animate = 0 } = {}) {
        let page = 0
        if (target.page === 'last') page = this.pages - 1
        else if (typeof target.page === 'number') page = target.page
        else if (typeof target.fraction === 'number') page = Math.round(target.fraction * (this.pages - 1))
        else if (target.anchor) page = this.pageOfAnchor(target.anchor)
        else if (typeof target.block === 'number') page = this.pageOfAnchor({ block: target.block, offset: 0 })
        else if (target.fragment) {
            const el = this.content.querySelector(`#${CSS.escape(target.fragment)}`)
            const rect = this.#rectOfTarget(el)
            page = this.#pageOfRect(rect) ?? 0
        }
        this.#setPage(page, target.anchor ?? null, { animate })
    }

    #rectOfTarget(el) {
        if (!el) return null
        const direct = el.getClientRects()[0]
        if (direct && (direct.width > 0 || direct.height > 0)) return direct
        if (el.parentElement && el.parentElement !== this.content) {
            const parentRect = el.parentElement.getClientRects()[0]
            if (parentRect) return parentRect
        }
        return el.nextElementSibling?.getClientRects()[0] ?? null
    }

    #setPage(page, anchor = null, { animate = 0 } = {}) {
        this.page = Math.max(0, Math.min(page, this.pages - 1))
        this.#anchor = anchor
        const offset = -this.page * this.#geometry.step
        this.content.style.transform = this.vertical
            ? `translate3d(0, ${offset}px, 0)` : `translate3d(${offset}px, 0, 0)`
        if (animate) this.#pulseTurn(animate)
        this.dispatchEvent(new CustomEvent('relocate', {
            detail: { section: this.section, page: this.page, pages: this.pages },
        }))
    }

    // Subtle reading-direction entrance so page turns feel tactile without exposing
    // the internal multi-column Y-axis overflow in vertical-rl mode.
    #pulseTurn(direction) {
        if (reducedMotion() || !this.viewport.animate) return
        this.#turnAnim?.cancel()
        // Vertical-rl progresses right-to-left (next enters from left → -16px → 0),
        // horizontal-tb progresses left-to-right (next enters from right → +16px → 0).
        const sign = this.vertical ? -direction : direction
        const shift = sign * 16
        this.#turnAnim = this.viewport.animate([
            { opacity: 0.72, transform: `translate3d(${shift}px, 0, 0)` },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ], {
            duration: 185,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        })
    }

    #pulseBoundary(direction) {
        if (reducedMotion() || !this.viewport.animate) return
        this.#turnAnim?.cancel()
        const sign = this.vertical ? direction : -direction
        const nudge = sign * 7
        this.#turnAnim = this.viewport.animate([
            { transform: 'translate3d(0, 0, 0)' },
            { transform: `translate3d(${nudge}px, 0, 0)`, offset: 0.4 },
            { transform: 'translate3d(0, 0, 0)' },
        ], {
            duration: 210,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        })
    }

    // ---- geometry helpers -------------------------------------------------

    #pageOfRect(rect) {
        if (!rect) return null
        const base = this.content.getBoundingClientRect()
        const pos = this.vertical ? rect.top - base.top : rect.left - base.left
        return Math.max(0, Math.floor((pos + 1) / this.#geometry.step))
    }

    // All non-ruby text nodes with their exact DOM textContent offsets.
    // Preserves whitespace-only nodes (e.g. full-width spaces) so offsets match SearchIndex.
    #allTextNodes(blockIndex) {
        if (!this.#allNodeCache.has(blockIndex)) {
            const nodes = []
            const block = this.#blocks[blockIndex]
            if (block) {
                const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
                let start = 0
                for (let node; (node = walker.nextNode());) {
                    const length = node.data.length
                    if (!isHidden(node) && length > 0) nodes.push({ node, start, length })
                    start += length
                }
            }
            this.#allNodeCache.set(blockIndex, nodes)
        }
        return this.#allNodeCache.get(blockIndex)
    }

    // Subset of text nodes containing at least one non-whitespace character,
    // used for reliable bounding-rect measurements.
    #visibleTextNodes(blockIndex) {
        if (!this.#visibleNodeCache.has(blockIndex)) {
            const visible = this.#allTextNodes(blockIndex).filter(n => n.node.data.trim().length > 0)
            this.#visibleNodeCache.set(blockIndex, visible)
        }
        return this.#visibleNodeCache.get(blockIndex)
    }

    #pageOfChar(node, offset) {
        const len = node.data.length
        if (!len || offset < 0 || offset >= len) return null
        // Avoid splitting a UTF-16 surrogate pair across Range boundaries.
        const code = node.data.charCodeAt(offset)
        if (code >= 0xdc00 && code <= 0xdfff && offset > 0) offset--
        const nextCode = node.data.charCodeAt(offset)
        const end = (nextCode >= 0xd800 && nextCode <= 0xdbff && offset + 1 < len)
            ? offset + 2 : offset + 1
        this.#range.setStart(node, offset)
        this.#range.setEnd(node, end)
        return this.#pageOfRect(this.#range.getClientRects()[0])
    }

    #firstCharPage(node) {
        const s = node.data
        for (let i = 0; i < s.length; i++) {
            if (!/\s/.test(s[i])) {
                const p = this.#pageOfChar(node, i)
                if (p !== null) return p
            }
        }
        return this.#pageOfChar(node, 0)
    }

    #lastCharPage(node) {
        const s = node.data
        for (let i = s.length - 1; i >= 0; i--) {
            if (!/\s/.test(s[i])) {
                const p = this.#pageOfChar(node, i)
                if (p !== null) return p
            }
        }
        return this.#pageOfChar(node, s.length - 1)
    }

    #blockStartPage(i) {
        const block = this.#blocks[i]
        if (!block) return null
        const first = this.#visibleTextNodes(i)[0]
        return (first ? this.#firstCharPage(first.node) : null)
            ?? this.#pageOfRect(block.getClientRects()[0])
    }

    #blockEndPage(i) {
        const block = this.#blocks[i]
        if (!block) return null
        const nodes = this.#visibleTextNodes(i)
        const last = nodes[nodes.length - 1]
        if (last) {
            const p = this.#lastCharPage(last.node)
            if (p !== null) return p
        }
        const rects = block.getClientRects()
        return this.#pageOfRect(rects[rects.length - 1])
    }

    // First index in [lo, hi) for which predicate is true; hi if none.
    #search(lo, hi, predicate) {
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (predicate(mid)) hi = mid
            else lo = mid + 1
        }
        return lo
    }

    // First visible character in block i on or after `page`.
    #anchorInBlock(i, page) {
        const nodes = this.#visibleTextNodes(i)
        const n = this.#search(0, nodes.length, k => (this.#lastCharPage(nodes[k].node) ?? -1) >= page)
        if (n >= nodes.length) return null
        const { node, start } = nodes[n]
        const offset = this.#search(0, node.data.length, k => (this.#pageOfChar(node, k) ?? -1) >= page)
        return { block: i, offset: start + offset }
    }

    // Anchor of the first character shown on the current page.
    currentAnchor() {
        if (this.#anchor) return this.#anchor
        const count = this.#blocks.length
        if (!count || this.isCover) return { block: 0, offset: 0 }
        const page = this.page
        // First block starting on or after this page…
        const first = this.#search(0, count, i => (this.#blockStartPage(i) ?? page) >= page)
        // …unless the block before it spills over onto this page.
        const prev = first - 1
        if (prev >= 0 && (this.#blockEndPage(prev) ?? -1) >= page)
            return this.#anchorInBlock(prev, page) ?? { block: Math.min(first, count - 1), offset: 0 }
        return { block: Math.min(first, count - 1), offset: 0 }
    }

    // Locate an anchor in the rendered content as { node, offset } (visible text only).
    // When `end` is true, match `<=` so exclusive end offsets stay at the end of the
    // preceding text node instead of crossing over an intervening <rt> element.
    #locate({ block, offset }, { end = false } = {}) {
        const nodes = this.#allTextNodes(block)
        if (!nodes.length) return null
        const hit = nodes.find(n => end ? offset <= n.start + n.length : offset < n.start + n.length)
        if (!hit) {
            const last = nodes[nodes.length - 1]
            return { node: last.node, offset: last.length }
        }
        return { node: hit.node, offset: Math.max(0, offset - hit.start) }
    }

    pageOfAnchor(anchor) {
        const block = Math.max(0, Math.min(anchor.block ?? 0, this.#blocks.length - 1))
        if (!this.#blocks.length || this.isCover) return 0
        const pos = this.#locate({ block, offset: anchor.offset ?? 0 })
        const page = pos && pos.offset < pos.node.data.length ? this.#pageOfChar(pos.node, pos.offset) : null
        return page ?? this.#blockStartPage(block) ?? 0
    }

    rangeFromAnchors(start, end) {
        const a = this.#locate(start)
        const b = this.#locate(end, { end: true })
        if (!a || !b) return null
        const range = document.createRange()
        range.setStart(a.node, a.offset)
        range.setEnd(b.node, b.offset)
        return range
    }
}
