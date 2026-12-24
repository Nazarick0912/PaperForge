// Both DOMParser implementations expose these parts of the KaTeX presentation tree.
interface ElementLike {
  nodeType: number;
  localName: string | null;
  nodeName: string;
  textContent: string | null;
  childNodes: ArrayLike<{ nodeType: number }>;
  attributes: ArrayLike<{ name: string; value: string }>;
}
type Term = { tag: string; text: string; parts: Term[]; width: number; height: number };
function children(el: ElementLike) {
  return Array.from(el.childNodes).filter((node): node is ElementLike => node.nodeType === 1);
}
export const mathOptions = {
  output: "mathml",
  displayMode: true,
  trust: false,
  throwOnError: true,
  strict: "error",
  maxExpand: 500,
  maxSize: 10,
} as const;
export function readEquation(
  latex: string,
  render: (latex: string, options: typeof mathOptions) => string,
  parse: (xml: string) => ElementLike | null,
) {
  let count = 0;
  const reject = (reason: string): never => {
    throw new Error("Cannot export this equation. " + reason + ". Edit or remove the formula.");
  };
  // Conservative bounds in em for one unsplit Office equation.
  function term(el: ElementLike, depth: number): Term {
    if (depth > 16 || ++count > 253) reject("The formula has too many terms or nesting levels");
    const tag = el.localName ?? el.nodeName;
    const invalid: Record<string, string> = {
      mtable: "matrices",
      mover: "accents or limits",
      munder: "limits",
      munderover: "limits",
      mstyle: "custom styles",
      mspace: "custom spacing",
    };
    if (Object.hasOwn(invalid, tag))
      reject("PowerPoint conversion does not support " + invalid[tag]);
    for (const attr of Array.from(el.attributes)) {
      if (tag === "mo" && attr.name === "stretchy" && attr.value === "false") continue;
      reject("The formula uses an unsupported " + attr.name + " attribute");
    }
    const parts = children(el).map((child) => term(child, depth + 1));
    if (["mi", "mn", "mo", "mtext"].includes(tag)) {
      const text = el.textContent ?? "";
      if (!text.trim() || parts.length) reject("A term is empty or invalid");
      const width = Array.from(text).reduce(
        (n, c) => n + (/[0-9]/.test(c) ? 0.59 : /[a-z]/.test(c) ? 0.68 : 1.1),
        0,
      );
      return { tag, text, parts, width: width + (tag === "mo" ? 0.45 : 0), height: 1.35 };
    }
    const [a, b, c] = parts;
    let width = parts.reduce((n, t) => n + t.width, 0),
      height = Math.max(...parts.map((p) => p.height));
    if (!a) return reject("The formula has an empty term");
    if (tag === "mfrac" && b && parts.length === 2) {
      width = Math.max(a.width, b.width) + 0.6;
      height = a.height + b.height + 0.45;
    } else if (tag === "msqrt" || (tag === "mroot" && parts.length === 2)) {
      width += 1.15;
      height += 0.45;
    } else if (
      ((tag === "msub" || tag === "msup") && parts.length === 2) ||
      (tag === "msubsup" && parts.length === 3)
    ) {
      width = a.width + Math.max(b!.width, c?.width ?? 0) * 0.85;
      height = a.height + (b!.height + (c?.height ?? 0)) * 0.65;
    } else if (tag !== "mrow") reject("The formula uses an unsupported " + tag + " element");
    return { tag, parts, text: "", width, height };
  }
  let xml: string;
  try {
    xml = render(latex, mathOptions);
  } catch {
    return reject("Check the LaTeX syntax and supported commands");
  }
  if (xml.length > 32768) reject("The formula is too large");
  const semantics = parse(xml);
  const [root, annotation, ...extra] = semantics ? children(semantics) : [];
  if (!root || annotation?.localName !== "annotation" || extra.length)
    return reject("The formula could not be read");
  return term(root, 0);
}
