# ADR-0016. Move and resize existing slide boxes

The project owner approved the format on 24 December 2026 for [#69](https://github.com/Nazarick0912/PaperForge/issues/69). Review by the other module owners is pending. This records the design only. The shared schema remains unchanged.

## Decision

Keep the four layouts as defaults. Save only boxes the lecturer changed in an optional per-slide `boxes` map. Keys are `title`, `subtitle`, `body`, `leftColumn`, `rightColumn`, and the [visual](0015-slide-visuals.md). Allow only roles present on that slide. Each value holds finite `x`, `y`, `width`, and `height` in points from the top left of the 960 by 540 slide.

Keep each rectangle inside the slide. Set a minimum width and height for each role so its content can fit at least one line or a usable visual with its citation. Enforce the same limits during editing and validation. Reject a visual that cannot fit legibly. Leave the footer and continuation markers under layout control.

The shared layout function applies the overrides before wrapping. A resize keeps the font size. Overflow continues on another page without clipping. Preview and PowerPoint use the same rectangles and page breaks.

## Editing and compatibility

Support mouse and keyboard movement, resizing, snapping, undo, and redo. A theme change or AI rewrite keeps the overrides. Warn before changing layout and clear the map only on confirmation. Removing a role clears its override. Reset layout removes the map. Ignore model-supplied positions.

Untouched slides keep their current appearance and export. The existing JSON storage needs no migration. Older strict readers reject slides with `boxes`.
