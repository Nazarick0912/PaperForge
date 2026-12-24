# `PortableContent` Domain Contract (`PF-02.3`)

> **Status**: Implemented in `@paperforge/shared` (`PF-02.3-C`) and independently technically accepted (`PF-02.3-D`: `ACCEPT WITH NON-BLOCKING OBSERVATIONS`; minor documentation observation `OBS-P02-008` resolved in `PF-02.3-R1`). Individual module-owner review for Modules 2–3 remains pending. Defines the runtime-independent canonical educational rich-content representation only — editor adapters, `Tiptap` integration, `KaTeX` rendering, HTML/PDF serializers, and Moodle XML generation are **not** implemented here (see [ADR-0007](../architecture/decisions/0007-educational-domain-architecture.md) and [Assessment Foundation Contract](./assessment-foundation.md)).

## 1. Purpose and Canonical Representation

`PortableContent` (`PortableContentSchema`) is PaperForge's canonical, editor-independent structured JSON representation for educational rich text and LaTeX mathematics across assessments. It decouples question prompts (and future `PF-02.4`/`PF-02.5` model answers, descriptive marking criteria, quiz explanations, and rich option content) from transient UI editor internals (`Tiptap`/`ProseMirror`), raw HTML, AI SDK schemas, and export engines.

```ts
type PortableContent = {
  blocks: ContentBlock[]; // at least 1 block
};
```

All schemas and inferred TypeScript types live in `packages/shared/src/schemas/portable-content.ts` and are exported through `"@paperforge/shared"`. Every object variant uses `z.strictObject` and rejects unknown fields (`ASM-INV-09`).

## 2. Supported Blocks and Inline Nodes

### Block Variants (`ContentBlockSchema` — discriminated on `type`)

| Exported Schema            | Inferred Type        | Canonical Shape                                | Validation Rules                                                                                           |
| -------------------------- | -------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `ParagraphBlockSchema`     | `ParagraphBlock`     | `{ type: "paragraph", inlines: InlineNode[] }` | `inlines.length >= 1`; must contain meaningful content (`ASM-INV-03`).                                     |
| `CodeBlockSchema`          | `CodeBlock`          | `{ type: "codeBlock", text: string }`          | Nonblank, at most 8,192 UTF-16 code units after line ending normalization.                                 |
| `BlockMathSchema`          | `BlockMath`          | `{ type: "blockMath", latex: string }`         | Non-whitespace `latex` preserved verbatim (`ASM-INV-05`).                                                  |
| `OrderedListBlockSchema`   | `OrderedListBlock`   | `{ type: "orderedList", items: ListItem[] }`   | `items.length >= 1`; ordinary 1-based list ordering; no custom `start` or numbering styles (`ASM-INV-06`). |
| `UnorderedListBlockSchema` | `UnorderedListBlock` | `{ type: "unorderedList", items: ListItem[] }` | `items.length >= 1`; flat bullet items; no custom bullet styles (`ASM-INV-06`).                            |

Each list item (`ListItemSchema` / `ListItem`) has shape `{ inlines: InlineNode[] }` (`inlines.length >= 1`, meaningful content required).

### Inline Variants (`InlineNodeSchema` — discriminated on `type`)

| Exported Schema        | Inferred Type    | Canonical Shape                                      | Validation Rules                                                                                                                                                                            |
| ---------------------- | ---------------- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TextInlineNodeSchema` | `TextInlineNode` | `{ type: "text", text: string, marks?: TextMark[] }` | `text.length >= 1` (empty `""` rejected; whitespace-only runs like `" "` allowed inside meaningful containers); `marks` optional, non-empty and duplicate-free when present (`ASM-INV-04`). |
| `InlineMathNodeSchema` | `InlineMathNode` | `{ type: "inlineMath", latex: string }`              | Non-whitespace `latex` preserved verbatim (`ASM-INV-05`).                                                                                                                                   |

## 3. Formatting-Mark Semantics (`TextMarkSchema` / `TextMark`)

- Allowed values: `"bold" | "italic"` (no underline, strikethrough, code, link, or arbitrary styling in initial scope).
- Both marks may coexist on one `TextInlineNode`. Empty arrays (`marks: []`) and duplicate marks (`["bold", "bold"]`) are rejected (`ASM-INV-04`).
- Marks have **set semantics**: `["bold", "italic"]` and `["italic", "bold"]` have identical formatting meaning, while `TextInlineNodeSchema` preserves the accepted array order without silently rewriting input. Future editor/export adapters may canonicalize mark order when checking semantic equivalence.

### Inline code in text

Text between a pair of backticks is shown as inline code. This is a display rule, not a mark, so the saved text keeps its backticks. Views and exports use `inlineSegments`, which follows CommonMark:

- Code ends at the next run of backticks with the same length. Two backticks can enclose code that contains one.
- A pair stays on one line and can cross bold or italic text. It cannot cross an equation. Backticks inside LaTeX are left alone.
- An unmatched backtick is ordinary text.

Titles and accepted answers are plain strings and stay as written. Slides do not show inline code yet.

### Multiline code

[ADR-0014](../architecture/decisions/0014-assessment-code-blocks.md) adds literal code to exam and quiz content. Normalize CRLF and lone CR to LF. Preserve leading, trailing and blank lines, spaces, tabs and punctuation. Show tabs at four-column stops in monospace. Escape code as text in HTML and Moodle XML. Never interpret markup, backticks, list markers or maths inside the block. The block has no language field. Existing paragraphs and slide content keep their previous meaning.

## 4. Flat List Scope

- `OrderedListBlock` and `UnorderedListBlock` are **strictly flat** (`ListItem` contains `inlines` only — no nested `blocks`, no recursive child lists, no `start` offset, and no numbering/bullet style attributes).
- This non-recursive structure avoids recursive JSON Schema cycles for future AI structured outputs and ensures graded subquestions are modeled in the assessment hierarchy (`PF-02.4`) rather than hidden inside rich-text lists.

## 5. Meaningful Content and Whitespace Preservation

- **Container meaningfulness (`ASM-INV-03`)**: Every `ParagraphBlock` and `ListItem` must contain either at least one `InlineMathNode` or at least one `TextInlineNode` with `text.trim().length > 0`.
  - Empty root `{ blocks: [] }`, empty paragraphs (`inlines: []`), and whitespace-only paragraphs/list items (`"   \t\n"`) are rejected.
  - Math-only prompts (a `BlockMath` alone, or a `ParagraphBlock` containing only `InlineMathNode`) are valid meaningful content.
- **Exact text & separator preservation (`ASM-INV-04`)**: Accepted `text` values are preserved verbatim — including leading/trailing whitespace, line breaks, Unicode, and mathematical symbols — without trimming or collapsing. Single-space text runs (`{ type: "text", text: " " }`) separating formatted spans or inline math expressions are valid and preserved intact.

## 6. LaTeX Storage Semantics

- `InlineMathNode.latex` and `BlockMath.latex` store raw non-whitespace LaTeX expressions without surrounding `$`, `$$`, `\(...\)`, or `\[...\]` delimiters.
- `@paperforge/shared` does **not** parse, render, normalize, or repair LaTeX. Nonblank malformed LaTeX (such as `"\frac{1}{2 + \unclosed"`) is structurally valid saved content so educator drafts or AI outputs awaiting educator correction can be persisted and surfaced with visible rendering diagnostics later (`ASM-INV-11`).

## 7. Valid and Invalid Examples

### Valid: Mixed Blocks and Whitespace-Separated Spans

```json
{
  "blocks": [
    {
      "type": "paragraph",
      "inlines": [
        { "type": "text", "text": "Show all steps", "marks": ["bold"] },
        { "type": "text", "text": " " },
        { "type": "text", "text": "clearly:", "marks": ["italic"] }
      ]
    },
    { "type": "blockMath", "latex": "f(x)=2x^2+3x-5" },
    {
      "type": "orderedList",
      "items": [
        { "inlines": [{ "type": "text", "text": "Determine the first derivative." }] },
        { "inlines": [{ "type": "text", "text": "Explain the stationary point." }] }
      ]
    }
  ]
}
```

### Invalid Examples (Rejected at Runtime)

- `{ "blocks": [] }` — empty `PortableContent`.
- `{ "type": "doc", "content": [{ "type": "paragraph" }] }` — raw Tiptap/ProseMirror wrapper (`ASM-INV-10`).
- `{ "blocks": [{ "type": "paragraph", "inlines": [{ "type": "text", "text": "   " }] }] }` — whitespace-only paragraph.
- `{ "type": "text", "text": "Hi", "marks": ["bold", "bold"] }` — duplicate mark.
- `{ "type": "orderedList", "start": 3, "items": [...] }` — unsupported list attribute / unknown key.

## 8. Literal Text vs. Executable HTML

`PortableContent` contains **no HTML node type**. Any string resembling markup inside `TextInlineNode.text` or `CodeBlock.text` (for example, `"Array<T>"`, `"a < b && c > 0"`, or `"<script>alert(1)</script>"`) is ordinary plain text, **never** executable HTML. `@paperforge/shared` performs no HTML sanitization or rendering; future browser, PDF, and Moodle XML adapters must HTML-escape prose text and guard XML `CDATA` boundaries (`]]>`).

## 9. Compatibility Investigation Findings & Future Adapter Obligations (`PF-02.3-A`)

The `PF-02.3-A` design investigation reported an isolated external headless compatibility experiment (using `@tiptap/core@3.35.1`, `@tiptap/starter-kit@3.35.1`, `@tiptap/extension-mathematics@3.35.1`, ProseMirror model `1.25.13`, `katex@0.19.1`, and `zod@4.6.7`). _(These are reported `PF-02.3-A` experimental findings from an external scratch harness — not production PaperForge code and not independently reproduced during the `PF-02.3-D` contract review.)_ The reported experiment covered:

- **Headless JSON round-trip**: Semantic preservation of nine valid representative content examples across `PortableContent` -> Tiptap/ProseMirror JSON -> `PortableContent` conversion.
- **KaTeX HTML + MathML generation**: Server-side `KaTeX` string generation (`output: "htmlAndMathml"`) for representative inline and block LaTeX expressions without warnings.
- **Constrained Moodle HTML/XML fragment generation**: Deterministic serialization of `PortableContent` into `<questiontext format="html">` `CDATA` fragments with HTML entity escaping, `CDATA` boundary protection, and MathJax `\(...\)` / `\[...\]` delimiters.
- **Explicit unsupported-content rejection**: Explicit rejection of unsupported block/inline nodes, marks, nested lists, non-default ordered-list attributes, and `hardBreak` nodes.
- **Malformed-LaTeX rendering probe**: Strict syntax-warning detection (`throwOnError: true`) paired with non-crashing visual fallback output (`throwOnError: false`) on malformed LaTeX.

Mandatory guardrails identified for future Module 3 implementation:

1. **Enforce ProseMirror grammar checks**: `ProseMirrorNode.fromJSON(schema, json)` only checks node/mark names; future editor adapters must also invoke `node.check()` and constrain `listItem` to `content: "paragraph"` (since stock `StarterKit` allows `paragraph block*` nested lists).
2. **Explicit unsupported-content reporting (`ASM-INV-10`)**: Editor and export converters must explicitly reject/report unsupported blocks (`heading`, `table`, `image`), unsupported marks (`link`, `strike`, `code`, `underline`), `hardBreak` nodes, nested lists, and non-default `orderedList` attributes (`start !== 1` or `type !== null`) rather than silently dropping or rewriting them.
3. **Transient empty editor state**: An empty Tiptap editor (`{ type: "doc", content: [{ type: "paragraph" }] }`) is transient frontend UI state only and must fail save conversion explicitly (`EMPTY_CONTENT`) rather than persisting empty blocks.
4. **Math rendering diagnostics (`ASM-INV-11`)**: Future KaTeX adapters should probe expressions (`throwOnError: true`) to surface visible educator warnings while rendering graceful fallback output (`throwOnError: false`) instead of crashing.

## 10. Explicit Exclusions and Unverified Capabilities

- **Excluded from `PortableContent`**: Tiptap/ProseMirror wrappers, raw HTML, CSS, font definitions, cursor/selection state, display question numbering, marks, answers, tables, images, links, nested lists, and executable scripts.
- **Still unimplemented / unverified**:
  - Production editor, math-rendering, PDF, and Moodle XML adapters remain unimplemented, and candidate dependencies (`Tiptap`, `KaTeX`, `Playwright`, and XML-writing libraries) are **not** installed or finalized (`DEC-006`).
  - Live browser `Tiptap` editing and paste behavior remain unverified.
  - Actual PDF rendering, A4 pagination, and font loading remain unverified.
  - Actual Moodle XML import into a live Moodle instance (including MathJax vs. legacy TeX filter configuration) remains unverified.
  - Gemini structured-output compatibility against `PortableContentSchema` and malformed-LaTeX UI/export diagnostics remain unverified future implementation work.
