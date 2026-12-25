// Comparisons of generated wording with source wording share these forms.
export const normalize = (s: string) =>
  s.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

export const words = (s: string): string[] => normalize(s).match(/[\p{L}\p{M}]+/gu) ?? [];

/** Whole words with single spaces, padded so that a search never matches part of a word. */
export const phrase = (s: string) =>
  " " +
  normalize(s)
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim() +
  " ";

export const knownUnit =
  /^(?:%|[kμµcmn]?g|[kcmn]?m|[mµ]?s|[mk]?L|°[CF]|Hz|[KMGT]?B|[kM]?W|[kM]?Pa|[kM]?J|[km]?m\/[hs])$/u;
