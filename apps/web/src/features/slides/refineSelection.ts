import { useEffect, useRef, useState } from "react";
import type { SlideBoxRole } from "@paperforge/shared";
import { refinePanel } from "./RefinePopover";

const refineArea = `.ed-slide-stage .ed-item-strip, .${refinePanel}`;
export function inRefineArea(target: EventTarget | null) {
  return target instanceof Element && !!target.closest(refineArea);
}

/** The Refine controls beside this slide that Tab can reach, in order. */
export function refineControls(slide: Element | null | undefined) {
  const strip = slide?.closest(".ed-slide-stage")?.querySelector(".ed-item-strip");
  return Array.from(
    strip?.querySelectorAll<HTMLElement>("button:enabled:not([tabindex='-1'])") ?? [],
  );
}

/**
 * The box selected on a slide. Opening Refine moves focus off the slide, so the box stays
 * selected until the lecturer uses something outside Refine.
 */
export function useRefineSelection(slideId: string | undefined) {
  const live = useRef<SlideBoxRole>(undefined);
  const refining = useRef(false);
  const [held, hold] = useState<{ slideId?: string; role?: SlideBoxRole }>({});
  useEffect(() => {
    // The window hears this before the slide drops its own selection.
    function track(e: Event) {
      refining.current = inRefineArea(e.target);
      if (!refining.current && !live.current) hold((current) => (current.role ? {} : current));
    }
    window.addEventListener("pointerdown", track, true);
    window.addEventListener("focusin", track, true);
    return () => {
      window.removeEventListener("pointerdown", track, true);
      window.removeEventListener("focusin", track, true);
    };
  }, []);
  function report(role: SlideBoxRole | undefined) {
    live.current = role;
    if (role || !refining.current) hold({ slideId, role });
  }
  return [held.slideId === slideId ? held.role : undefined, report] as const;
}
