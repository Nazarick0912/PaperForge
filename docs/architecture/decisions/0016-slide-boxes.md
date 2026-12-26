# ADR-0016. Move and resize existing slide boxes

The project owner approved the format on 24 December 2026 for [#69](https://github.com/Nazarick0912/PaperForge/issues/69). Review by the other module owners is pending.

## Decision

Keep the four layouts as defaults. Save only boxes the lecturer changed in an optional per-slide `boxes` map. Keys are `title`, `subtitle`, `body`, `leftColumn`, `rightColumn`, and [`visual`](0015-slide-visuals.md). Allow only roles present on that slide. Each value holds finite `x`, `y`, `width`, and `height` in points from the top left of the 960 by 540 slide.

Keep each rectangle inside the slide. Set a minimum width and height for each role so its content can fit at least one line or a usable visual with its citation. Enforce the same limits during editing and validation. Reject a visual that cannot fit legibly. Leave the footer and continuation markers under layout control.

The shared layout function applies the overrides before wrapping. A resize keeps the font size. Overflow continues on another page without clipping. Preview and PowerPoint use the same rectangles and page breaks.

## Bounds and overflow

The usable rectangle ends at y = 494, above the footer. Columns reserve 10 points on both sides and 12 above for their rule. The minimum sizes in points are 144 × 48 for titles, 120 × 30 for subtitles, 144 × 40 for bodies, 144 × 36 for columns and 120 × 60 for visuals. Visuals must also pass the [readability checks](0015-slide-visuals.md). A cited visual reserves the last 40 points for its source.

Measure the automatic layout first. Keep its type sizes, paragraph gaps and first page for each role. Wrap only the changed text at the new width. Reuse the rectangle on every continuation page. Omit the repeated title when the title itself continues or a text box occupies the heading strip. A column includes its heading and rule. Overlaps leave both boxes in place. Draw slide text above pictures and tables.

## Editing and compatibility

Click text to edit it immediately. Drag a frame edge to move the box or a handle to resize it. Snap within five screen pixels of the slide centre, margins and neighbouring boxes. Hold Alt for free movement. Escape cancels the preview. Follow a box to its new page if it leaves the current page during a drag. Round coordinates and sizes to sixteenths of a point before enforcing the bounds. Releasing the pointer commits one undo step.

Tab to a frame to move it in four-point steps with the arrow keys. Shift with an arrow changes the width or height. Undo groups consecutive moves or resizes on the same box. Text selection takes precedence over every frame. Keep the 24-pixel handles outside the box and hide a side handle if it would overlap a corner. The Move grip below the slide remains available when text covers the edges. Enter focuses the text. Text editing keeps the usual caret keys.

Below 640 CSS pixels, a selected box has the same Move grip and larger handles. Only the grip and handles respond to a drag, so a swipe anywhere else still scrolls the page. A touch counts as a drag after five screen pixels. At the edge of the slide a handle moves inwards, so all of it stays on the screen and clear of the buttons below. The outline of a visual sits four pixels outside its box, clear of chart labels. Buttons beside the grip move or resize a selected visual in ten-point steps without a drag. ([#119](https://github.com/Nazarick0912/PaperForge/issues/119))

A theme change or AI rewrite keeps the overrides. If a new font, visual or citation needs more room, grow the visual in place by the fewest total points of width and height. If it cannot fit there, remove only its override and use automatic placement. Undo restores the edit and rectangle together. Warn before changing layout and clear the map only on confirmation. Removing a role clears its override. Reset layout removes the map. Ignore model-supplied positions.

Untouched slides keep their current appearance and export. The existing JSON storage needs no migration. Older strict readers reject slides with `boxes`.
