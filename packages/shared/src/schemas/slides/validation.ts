import { SlideDeckSchema, SlideSectionSchema, type SlideDeck, type SlideSection } from "./deck.js";
import {
  UuidV4Schema,
  copyOptionalAssociation,
  deepClonePlain,
  formatZodPath,
  normalizeUuid,
  optionalAssociationMatches,
} from "./internal.js";
import { SlideSchema, type Slide } from "./layouts.js";
import { SlideOutlineSchema, type SlideOutline } from "./outline.js";

export type SlideOutlineConformityIssueCode =
  | "OUTLINE_ID_MISMATCH"
  | "OUTLINE_ENTITY_ID_COLLISION"
  | "SECTION_COUNT_MISMATCH"
  | "SECTION_ASSOCIATION_MISMATCH"
  | "SLIDE_COUNT_MISMATCH"
  | "SLIDE_ASSOCIATION_MISMATCH"
  | "SLIDE_LAYOUT_MISMATCH";

export type SlideOutlineConformityIssue = {
  code: SlideOutlineConformityIssueCode;
  path: string;
  message: string;
};

export type SlideOutlineConformityResult =
  | {
      conforms: true;
      issues: [];
    }
  | {
      conforms: false;
      issues: SlideOutlineConformityIssue[];
    };

export type ReplaceSlideOptions = {
  outline?: SlideOutline;
};

export type SlideReplacementIssueCode =
  | "INVALID_DECK"
  | "INVALID_TARGET_ID"
  | "INVALID_REPLACEMENT"
  | "INVALID_OUTLINE"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_SLIDE"
  | "IDENTITY_MISMATCH"
  | "LAYOUT_MISMATCH"
  | "OUTLINE_ASSOCIATION_MISMATCH"
  | "INVALID_RESULT"
  | "OUTLINE_NONCONFORMITY";

export type SlideReplacementIssue = {
  code: SlideReplacementIssueCode;
  path: string;
  message: string;
};

export type SlideReplacementResult =
  | {
      ok: true;
      deck: SlideDeck;
    }
  | {
      ok: false;
      issues: SlideReplacementIssue[];
    };

export type ReplaceSlideSectionOptions = {
  outline?: SlideOutline;
};

export type SlideSectionReplacementIssueCode =
  | "INVALID_DECK"
  | "INVALID_TARGET_ID"
  | "INVALID_REPLACEMENT"
  | "INVALID_OUTLINE"
  | "TARGET_NOT_FOUND"
  | "TARGET_NOT_SECTION"
  | "IDENTITY_MISMATCH"
  | "OUTLINE_ASSOCIATION_MISMATCH"
  | "MISSING_SLIDE_IDENTITY"
  | "UNEXPECTED_SLIDE_IDENTITY"
  | "SLIDE_ORDER_MISMATCH"
  | "LAYOUT_MISMATCH"
  | "INVALID_RESULT"
  | "OUTLINE_NONCONFORMITY";

export type SlideSectionReplacementIssue = {
  code: SlideSectionReplacementIssueCode;
  path: string;
  message: string;
};

export type SlideSectionReplacementResult =
  | {
      ok: true;
      deck: SlideDeck;
    }
  | {
      ok: false;
      issues: SlideSectionReplacementIssue[];
    };

function collectOutlineOwnedIds(outline: SlideOutline): Map<string, string> {
  const owned = new Map<string, string>();
  owned.set(normalizeUuid(outline.id), "outline root");

  for (let sectionIndex = 0; sectionIndex < outline.sections.length; sectionIndex += 1) {
    const section = outline.sections[sectionIndex];
    if (!section) {
      continue;
    }

    owned.set(normalizeUuid(section.id), `outline section [${sectionIndex}]`);
    for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
      const slide = section.slides[slideIndex];
      if (!slide) {
        continue;
      }

      owned.set(normalizeUuid(slide.id), `outline slide [${sectionIndex}][${slideIndex}]`);
    }
  }

  return owned;
}

export function checkSlideOutlineConformity(
  deck: SlideDeck,
  outline: SlideOutline,
): SlideOutlineConformityResult {
  const issues: SlideOutlineConformityIssue[] = [];

  // 1. Root outlineId match
  if (deck.outlineId === undefined) {
    issues.push({
      code: "OUTLINE_ID_MISMATCH",
      path: "outlineId",
      message: `Deck is missing outlineId expected to match outline "${outline.id}"`,
    });
  } else if (normalizeUuid(deck.outlineId) !== normalizeUuid(outline.id)) {
    issues.push({
      code: "OUTLINE_ID_MISMATCH",
      path: "outlineId",
      message: `Deck outlineId "${deck.outlineId}" does not match outline "${outline.id}"`,
    });
  }

  // 2. Deck-owned IDs must not collide with any outline-owned ID
  const outlineOwnedIds = collectOutlineOwnedIds(outline);

  const deckRootCollision = outlineOwnedIds.get(normalizeUuid(deck.id));
  if (deckRootCollision !== undefined) {
    issues.push({
      code: "OUTLINE_ENTITY_ID_COLLISION",
      path: "id",
      message: `Deck root id "${deck.id}" collides with ${deckRootCollision}`,
    });
  }

  for (let sectionIndex = 0; sectionIndex < deck.sections.length; sectionIndex += 1) {
    const section = deck.sections[sectionIndex];
    if (!section) {
      continue;
    }

    const sectionCollision = outlineOwnedIds.get(normalizeUuid(section.id));
    if (sectionCollision !== undefined) {
      issues.push({
        code: "OUTLINE_ENTITY_ID_COLLISION",
        path: `sections[${sectionIndex}].id`,
        message: `Deck section id "${section.id}" collides with ${sectionCollision}`,
      });
    }

    for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
      const slide = section.slides[slideIndex];
      if (!slide) {
        continue;
      }

      const slideCollision = outlineOwnedIds.get(normalizeUuid(slide.id));
      if (slideCollision !== undefined) {
        issues.push({
          code: "OUTLINE_ENTITY_ID_COLLISION",
          path: `sections[${sectionIndex}].slides[${slideIndex}].id`,
          message: `Deck slide id "${slide.id}" collides with ${slideCollision}`,
        });
      }
    }
  }

  // 3. Section count match
  if (deck.sections.length !== outline.sections.length) {
    issues.push({
      code: "SECTION_COUNT_MISMATCH",
      path: "sections",
      message: `Expected ${outline.sections.length} section(s) from outline, found ${deck.sections.length}`,
    });
  }

  // 4. Compare overlapping sections and slides in order
  const comparableSections = Math.min(deck.sections.length, outline.sections.length);
  for (let sectionIndex = 0; sectionIndex < comparableSections; sectionIndex += 1) {
    const deckSection = deck.sections[sectionIndex];
    const outlineSection = outline.sections[sectionIndex];
    if (!deckSection || !outlineSection) {
      continue;
    }

    const sectionPath = `sections[${sectionIndex}]`;

    if (deckSection.outlineSectionId === undefined) {
      issues.push({
        code: "SECTION_ASSOCIATION_MISMATCH",
        path: `${sectionPath}.outlineSectionId`,
        message: `Section at index ${sectionIndex} is missing outlineSectionId expected to match "${outlineSection.id}"`,
      });
    } else if (normalizeUuid(deckSection.outlineSectionId) !== normalizeUuid(outlineSection.id)) {
      issues.push({
        code: "SECTION_ASSOCIATION_MISMATCH",
        path: `${sectionPath}.outlineSectionId`,
        message: `Section at index ${sectionIndex} references outlineSectionId "${deckSection.outlineSectionId}", expected "${outlineSection.id}"`,
      });
    }

    if (deckSection.slides.length !== outlineSection.slides.length) {
      issues.push({
        code: "SLIDE_COUNT_MISMATCH",
        path: `${sectionPath}.slides`,
        message: `Section at index ${sectionIndex} expected ${outlineSection.slides.length} slide(s) from outline, found ${deckSection.slides.length}`,
      });
    }

    const comparableSlides = Math.min(deckSection.slides.length, outlineSection.slides.length);
    for (let slideIndex = 0; slideIndex < comparableSlides; slideIndex += 1) {
      const deckSlide = deckSection.slides[slideIndex];
      const outlineSlide = outlineSection.slides[slideIndex];
      if (!deckSlide || !outlineSlide) {
        continue;
      }

      const slidePath = `${sectionPath}.slides[${slideIndex}]`;

      if (deckSlide.outlineSlideId === undefined) {
        issues.push({
          code: "SLIDE_ASSOCIATION_MISMATCH",
          path: `${slidePath}.outlineSlideId`,
          message: `Slide at ${slidePath} is missing outlineSlideId expected to match "${outlineSlide.id}"`,
        });
      } else if (normalizeUuid(deckSlide.outlineSlideId) !== normalizeUuid(outlineSlide.id)) {
        issues.push({
          code: "SLIDE_ASSOCIATION_MISMATCH",
          path: `${slidePath}.outlineSlideId`,
          message: `Slide at ${slidePath} references outlineSlideId "${deckSlide.outlineSlideId}", expected "${outlineSlide.id}"`,
        });
      }

      if (outlineSlide.layout !== undefined && deckSlide.layout !== outlineSlide.layout) {
        issues.push({
          code: "SLIDE_LAYOUT_MISMATCH",
          path: `${slidePath}.layout`,
          message: `Slide at ${slidePath} has layout "${deckSlide.layout}", expected planned layout "${outlineSlide.layout}"`,
        });
      }
    }
  }

  if (issues.length > 0) {
    return { conforms: false, issues };
  }

  return { conforms: true, issues: [] };
}

type SlideTargetLookup =
  | { found: false }
  | {
      found: true;
      isSlide: false;
      entityLabel: "slide deck root" | "slide section";
      path: string;
    }
  | {
      found: true;
      isSlide: true;
      sectionIndex: number;
      slideIndex: number;
      targetSlide: Slide;
      path: string;
    };

function findDeckSlideTarget(deck: SlideDeck, normalizedTargetId: string): SlideTargetLookup {
  if (normalizeUuid(deck.id) === normalizedTargetId) {
    return {
      found: true,
      isSlide: false,
      entityLabel: "slide deck root",
      path: "id",
    };
  }

  for (let sectionIndex = 0; sectionIndex < deck.sections.length; sectionIndex += 1) {
    const section = deck.sections[sectionIndex];
    if (!section) {
      continue;
    }

    const sectionPath = `sections[${sectionIndex}]`;
    if (normalizeUuid(section.id) === normalizedTargetId) {
      return {
        found: true,
        isSlide: false,
        entityLabel: "slide section",
        path: `${sectionPath}.id`,
      };
    }

    for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
      const slide = section.slides[slideIndex];
      if (slide && normalizeUuid(slide.id) === normalizedTargetId) {
        return {
          found: true,
          isSlide: true,
          sectionIndex,
          slideIndex,
          targetSlide: slide,
          path: `${sectionPath}.slides[${slideIndex}]`,
        };
      }
    }
  }

  return { found: false };
}

export function replaceSlide(
  deck: SlideDeck,
  targetSlideId: string,
  replacement: Slide,
  options?: ReplaceSlideOptions,
): SlideReplacementResult {
  const inputIssues: SlideReplacementIssue[] = [];

  const parsedDeck = SlideDeckSchema.safeParse(deck);
  if (!parsedDeck.success) {
    for (const issue of parsedDeck.error.issues) {
      inputIssues.push({
        code: "INVALID_DECK",
        path: formatZodPath(issue.path) || "deck",
        message: issue.message,
      });
    }
  }

  const parsedTargetId = UuidV4Schema.safeParse(targetSlideId);
  if (!parsedTargetId.success) {
    inputIssues.push({
      code: "INVALID_TARGET_ID",
      path: "targetSlideId",
      message: parsedTargetId.error.issues[0]?.message ?? "targetSlideId must be a valid UUID v4",
    });
  }

  const parsedReplacement = SlideSchema.safeParse(replacement);
  if (!parsedReplacement.success) {
    for (const issue of parsedReplacement.error.issues) {
      const subPath = formatZodPath(issue.path);
      inputIssues.push({
        code: "INVALID_REPLACEMENT",
        path: subPath.length > 0 ? `replacement.${subPath}` : "replacement",
        message: issue.message,
      });
    }
  }

  let parsedOutline: SlideOutline | undefined;
  if (options?.outline !== undefined) {
    const outlineResult = SlideOutlineSchema.safeParse(options.outline);
    if (!outlineResult.success) {
      for (const issue of outlineResult.error.issues) {
        const subPath = formatZodPath(issue.path);
        inputIssues.push({
          code: "INVALID_OUTLINE",
          path: subPath.length > 0 ? `outline.${subPath}` : "outline",
          message: issue.message,
        });
      }
    } else {
      parsedOutline = outlineResult.data;
    }
  }

  if (
    inputIssues.length > 0 ||
    !parsedDeck.success ||
    !parsedTargetId.success ||
    !parsedReplacement.success
  ) {
    return { ok: false, issues: inputIssues };
  }

  const lookup = findDeckSlideTarget(parsedDeck.data, normalizeUuid(parsedTargetId.data));

  if (!lookup.found) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_FOUND",
          path: "targetSlideId",
          message: `No slide with ID "${parsedTargetId.data}" was found in this slide deck`,
        },
      ],
    };
  }

  if (!lookup.isSlide) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_SLIDE",
          path: lookup.path,
          message: `Target ID "${parsedTargetId.data}" refers to a ${lookup.entityLabel}, not a slide`,
        },
      ],
    };
  }

  const { sectionIndex: targetSectionIndex, slideIndex: targetSlideIndex, targetSlide } = lookup;
  const replacementData = parsedReplacement.data;
  const constraintIssues: SlideReplacementIssue[] = [];

  if (normalizeUuid(replacementData.id) !== normalizeUuid(targetSlide.id)) {
    constraintIssues.push({
      code: "IDENTITY_MISMATCH",
      path: `${lookup.path}.id`,
      message: `Replacement slide ID "${replacementData.id}" does not match target slide ID "${targetSlide.id}"`,
    });
  }

  if (replacementData.layout !== targetSlide.layout) {
    constraintIssues.push({
      code: "LAYOUT_MISMATCH",
      path: `${lookup.path}.layout`,
      message: `Replacement layout "${replacementData.layout}" must preserve target slide layout "${targetSlide.layout}"`,
    });
  }

  if (!optionalAssociationMatches(targetSlide.outlineSlideId, replacementData.outlineSlideId)) {
    constraintIssues.push({
      code: "OUTLINE_ASSOCIATION_MISMATCH",
      path: `${lookup.path}.outlineSlideId`,
      message: `Replacement outlineSlideId must preserve target outlineSlideId (${targetSlide.outlineSlideId ?? "unassigned"})`,
    });
  }

  if (constraintIssues.length > 0) {
    return { ok: false, issues: constraintIssues };
  }

  const preservedReplacement = deepClonePlain(replacementData);
  preservedReplacement.id = targetSlide.id;
  copyOptionalAssociation(
    preservedReplacement as Record<string, unknown>,
    "outlineSlideId",
    targetSlide as Record<string, unknown>,
  );

  const clonedDeck = deepClonePlain(parsedDeck.data);
  clonedDeck.sections = parsedDeck.data.sections.map((section, sIdx) => {
    if (sIdx !== targetSectionIndex) {
      return deepClonePlain(section);
    }
    const clonedSection = deepClonePlain(section);
    clonedSection.slides = section.slides.map((slide, slIdx) =>
      slIdx === targetSlideIndex ? preservedReplacement : deepClonePlain(slide),
    );
    return clonedSection;
  });

  const validatedResult = SlideDeckSchema.safeParse(clonedDeck);
  if (!validatedResult.success) {
    return {
      ok: false,
      issues: validatedResult.error.issues.map((issue) => ({
        code: "INVALID_RESULT",
        path: formatZodPath(issue.path) || "deck",
        message: issue.message,
      })),
    };
  }

  if (parsedOutline !== undefined) {
    const conformity = checkSlideOutlineConformity(validatedResult.data, parsedOutline);
    if (!conformity.conforms) {
      return {
        ok: false,
        issues: conformity.issues.map((issue) => ({
          code: "OUTLINE_NONCONFORMITY",
          path: issue.path,
          message: `[${issue.code}] ${issue.message}`,
        })),
      };
    }
  }

  return {
    ok: true,
    deck: validatedResult.data,
  };
}

type SectionTargetLookup =
  | { found: false }
  | {
      found: true;
      isSection: false;
      entityLabel: "slide deck root" | "slide";
      path: string;
    }
  | {
      found: true;
      isSection: true;
      sectionIndex: number;
      targetSection: SlideSection;
      path: string;
    };

function findDeckSectionTarget(deck: SlideDeck, normalizedTargetId: string): SectionTargetLookup {
  if (normalizeUuid(deck.id) === normalizedTargetId) {
    return {
      found: true,
      isSection: false,
      entityLabel: "slide deck root",
      path: "id",
    };
  }

  for (let sectionIndex = 0; sectionIndex < deck.sections.length; sectionIndex += 1) {
    const section = deck.sections[sectionIndex];
    if (!section) {
      continue;
    }

    const sectionPath = `sections[${sectionIndex}]`;
    if (normalizeUuid(section.id) === normalizedTargetId) {
      return {
        found: true,
        isSection: true,
        sectionIndex,
        targetSection: section,
        path: sectionPath,
      };
    }

    for (let slideIndex = 0; slideIndex < section.slides.length; slideIndex += 1) {
      const slide = section.slides[slideIndex];
      if (slide && normalizeUuid(slide.id) === normalizedTargetId) {
        return {
          found: true,
          isSection: false,
          entityLabel: "slide",
          path: `${sectionPath}.slides[${slideIndex}].id`,
        };
      }
    }
  }

  return { found: false };
}

export function replaceSlideSection(
  deck: SlideDeck,
  targetSectionId: string,
  replacement: SlideSection,
  options?: ReplaceSlideSectionOptions,
): SlideSectionReplacementResult {
  const inputIssues: SlideSectionReplacementIssue[] = [];

  const parsedDeck = SlideDeckSchema.safeParse(deck);
  if (!parsedDeck.success) {
    for (const issue of parsedDeck.error.issues) {
      inputIssues.push({
        code: "INVALID_DECK",
        path: formatZodPath(issue.path) || "deck",
        message: issue.message,
      });
    }
  }

  const parsedTargetId = UuidV4Schema.safeParse(targetSectionId);
  if (!parsedTargetId.success) {
    inputIssues.push({
      code: "INVALID_TARGET_ID",
      path: "targetSectionId",
      message: parsedTargetId.error.issues[0]?.message ?? "targetSectionId must be a valid UUID v4",
    });
  }

  const parsedReplacement = SlideSectionSchema.safeParse(replacement);
  if (!parsedReplacement.success) {
    for (const issue of parsedReplacement.error.issues) {
      const subPath = formatZodPath(issue.path);
      inputIssues.push({
        code: "INVALID_REPLACEMENT",
        path: subPath.length > 0 ? `replacement.${subPath}` : "replacement",
        message: issue.message,
      });
    }
  }

  let parsedOutline: SlideOutline | undefined;
  if (options?.outline !== undefined) {
    const outlineResult = SlideOutlineSchema.safeParse(options.outline);
    if (!outlineResult.success) {
      for (const issue of outlineResult.error.issues) {
        const subPath = formatZodPath(issue.path);
        inputIssues.push({
          code: "INVALID_OUTLINE",
          path: subPath.length > 0 ? `outline.${subPath}` : "outline",
          message: issue.message,
        });
      }
    } else {
      parsedOutline = outlineResult.data;
    }
  }

  if (
    inputIssues.length > 0 ||
    !parsedDeck.success ||
    !parsedTargetId.success ||
    !parsedReplacement.success
  ) {
    return { ok: false, issues: inputIssues };
  }

  const lookup = findDeckSectionTarget(parsedDeck.data, normalizeUuid(parsedTargetId.data));

  if (!lookup.found) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_FOUND",
          path: "targetSectionId",
          message: `No slide section with ID "${parsedTargetId.data}" was found in this slide deck`,
        },
      ],
    };
  }

  if (!lookup.isSection) {
    return {
      ok: false,
      issues: [
        {
          code: "TARGET_NOT_SECTION",
          path: lookup.path,
          message: `Target ID "${parsedTargetId.data}" refers to a ${lookup.entityLabel}, not a slide section`,
        },
      ],
    };
  }

  const { sectionIndex: targetSectionIndex, targetSection } = lookup;
  const replacementData = parsedReplacement.data;
  const constraintIssues: SlideSectionReplacementIssue[] = [];

  if (normalizeUuid(replacementData.id) !== normalizeUuid(targetSection.id)) {
    constraintIssues.push({
      code: "IDENTITY_MISMATCH",
      path: `${lookup.path}.id`,
      message: `Replacement section ID "${replacementData.id}" does not match target section ID "${targetSection.id}"`,
    });
  }

  if (
    !optionalAssociationMatches(targetSection.outlineSectionId, replacementData.outlineSectionId)
  ) {
    constraintIssues.push({
      code: "OUTLINE_ASSOCIATION_MISMATCH",
      path: `${lookup.path}.outlineSectionId`,
      message: `Replacement outlineSectionId must preserve target outlineSectionId (${targetSection.outlineSectionId ?? "unassigned"})`,
    });
  }

  // Compare case-insensitive slide identity sets first (Amendment 4)
  const originalSlidesByNormId = new Map<string, { slide: Slide; index: number }>();
  for (let index = 0; index < targetSection.slides.length; index += 1) {
    const slide = targetSection.slides[index];
    if (slide) {
      originalSlidesByNormId.set(normalizeUuid(slide.id), { slide, index });
    }
  }

  const replacementSlidesByNormId = new Map<string, { slide: Slide; index: number }>();
  for (let index = 0; index < replacementData.slides.length; index += 1) {
    const slide = replacementData.slides[index];
    if (slide) {
      replacementSlidesByNormId.set(normalizeUuid(slide.id), { slide, index });
    }
  }

  let hasIdentitySetMismatch = false;

  for (const [normId, { slide: origSlide, index: origIdx }] of originalSlidesByNormId) {
    if (!replacementSlidesByNormId.has(normId)) {
      hasIdentitySetMismatch = true;
      constraintIssues.push({
        code: "MISSING_SLIDE_IDENTITY",
        path: `${lookup.path}.slides[${origIdx}].id`,
        message: `Replacement section is missing original slide identity "${origSlide.id}"`,
      });
    }
  }

  for (const [normId, { slide: repSlide, index: repIdx }] of replacementSlidesByNormId) {
    if (!originalSlidesByNormId.has(normId)) {
      hasIdentitySetMismatch = true;
      constraintIssues.push({
        code: "UNEXPECTED_SLIDE_IDENTITY",
        path: `${lookup.path}.slides[${repIdx}].id`,
        message: `Replacement section contains unexpected slide identity "${repSlide.id}"`,
      });
    }
  }

  // Only check ordering when identity sets match identically
  if (!hasIdentitySetMismatch) {
    let orderMismatch = false;
    for (let index = 0; index < targetSection.slides.length; index += 1) {
      const origSlide = targetSection.slides[index];
      const repSlide = replacementData.slides[index];
      if (origSlide && repSlide && normalizeUuid(repSlide.id) !== normalizeUuid(origSlide.id)) {
        orderMismatch = true;
        break;
      }
    }

    if (orderMismatch) {
      constraintIssues.push({
        code: "SLIDE_ORDER_MISMATCH",
        path: `${lookup.path}.slides`,
        message: `Replacement section slides must preserve original slide ordering in ${lookup.path}`,
      });
    }
  }

  // Validate per-slide layout and outlineSlideId preservation for every matched slide
  for (const [normId, { slide: origSlide, index: origIdx }] of originalSlidesByNormId) {
    const matched = replacementSlidesByNormId.get(normId);
    if (!matched) {
      continue;
    }

    const repSlide = matched.slide;
    const slidePath = `${lookup.path}.slides[${origIdx}]`;

    if (repSlide.layout !== origSlide.layout) {
      constraintIssues.push({
        code: "LAYOUT_MISMATCH",
        path: `${slidePath}.layout`,
        message: `Replacement slide "${origSlide.id}" layout "${repSlide.layout}" must preserve original layout "${origSlide.layout}"`,
      });
    }

    if (!optionalAssociationMatches(origSlide.outlineSlideId, repSlide.outlineSlideId)) {
      constraintIssues.push({
        code: "OUTLINE_ASSOCIATION_MISMATCH",
        path: `${slidePath}.outlineSlideId`,
        message: `Replacement slide "${origSlide.id}" outlineSlideId must preserve target outlineSlideId (${origSlide.outlineSlideId ?? "unassigned"})`,
      });
    }
  }

  if (constraintIssues.length > 0) {
    return { ok: false, issues: constraintIssues };
  }

  const preservedSection = deepClonePlain(replacementData);
  preservedSection.id = targetSection.id;
  copyOptionalAssociation(
    preservedSection as Record<string, unknown>,
    "outlineSectionId",
    targetSection as Record<string, unknown>,
  );
  preservedSection.slides = replacementData.slides.map((repSlide, index) => {
    const origSlide = targetSection.slides[index]!;
    const preservedSlide = deepClonePlain(repSlide);
    preservedSlide.id = origSlide.id;
    copyOptionalAssociation(
      preservedSlide as Record<string, unknown>,
      "outlineSlideId",
      origSlide as Record<string, unknown>,
    );
    return preservedSlide;
  });

  const clonedDeck = deepClonePlain(parsedDeck.data);
  clonedDeck.sections = parsedDeck.data.sections.map((section, sIdx) =>
    sIdx === targetSectionIndex ? preservedSection : deepClonePlain(section),
  );

  const validatedResult = SlideDeckSchema.safeParse(clonedDeck);
  if (!validatedResult.success) {
    return {
      ok: false,
      issues: validatedResult.error.issues.map((issue) => ({
        code: "INVALID_RESULT",
        path: formatZodPath(issue.path) || "deck",
        message: issue.message,
      })),
    };
  }

  if (parsedOutline !== undefined) {
    const conformity = checkSlideOutlineConformity(validatedResult.data, parsedOutline);
    if (!conformity.conforms) {
      return {
        ok: false,
        issues: conformity.issues.map((issue) => ({
          code: "OUTLINE_NONCONFORMITY",
          path: issue.path,
          message: `[${issue.code}] ${issue.message}`,
        })),
      };
    }
  }

  return {
    ok: true,
    deck: validatedResult.data,
  };
}
