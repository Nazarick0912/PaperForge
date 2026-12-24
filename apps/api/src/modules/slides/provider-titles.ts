// Studio removes separators, splits camel case and numbers duplicate deck titles.
// Compare labels only. A matching word in the lesson itself is still evidence.
function titleKey(value: string) {
  return value
    .normalize("NFKC")
    .toLowerCase()
    .trim()
    .replace(/(?:\s*\(\d+\)|\.(?:pdf|docx|pptx))+$/u, "")
    .replace(/[\s._\p{Pd}]+/gu, "");
}

export function providerTitles(names: Iterable<string>) {
  const privateTitles = new Set<string>();
  for (const name of names) {
    privateTitles.add(titleKey(name));
    const topic = name
      .replace(/\.(pdf|docx|pptx)$/iu, "")
      .replace(/[_\p{Pd}]+/gu, " ")
      .replace(/\s+(?:v(?:ersion\s*)?\d+(?:\.\d+)*(?:\s+final)?|final\s+v\d+(?:\.\d+)*)$/iu, "")
      .replace(/^[a-z]{2,6}\s*\d{3,5}[a-z]?\b[\s:]*/iu, "")
      .replace(/\s*[:]?\s+lecture(?:\s+notes)?$/iu, "");
    if (topic.trim()) privateTitles.add(titleKey(topic));
  }
  function safeTitle(value: unknown) {
    return typeof value === "string" && privateTitles.has(titleKey(value)) ? "Slide deck" : value;
  }
  return (key: string, value: unknown) => {
    if (key === "otherSlides" && Array.isArray(value)) return value.map(safeTitle);
    return key === "title" || key === "section" || key === "source" ? safeTitle(value) : value;
  };
}
