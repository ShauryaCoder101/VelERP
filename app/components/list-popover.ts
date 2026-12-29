"use client";

import { useCallback, useEffect, useRef } from "react";

/* The list every picker drops below its field, and the word matcher they all share.
 *
 * The list opens in the top layer (popover, manual mode) rather than under the field. It
 * has to be readable over a table that scrolls sideways and inside a dialog that scrolls
 * down; anything drawn in the flow gets cut off by one or the other. The price of the top
 * layer is that nothing moves the list when the page moves, so it is placed from the
 * trigger's rectangle and placed again on every scroll and resize, flipping above the
 * field when there is no room below and closing once the field has scrolled out of sight. */

const GAP = 4;
const MAX_HEIGHT = 280;
const MIN_WIDTH = 220;

type Trigger = HTMLElement | null;

export function useListPopover(open: boolean, close: () => void, minWidth = MIN_WIDTH) {
  const trigger = useRef<Trigger>(null);
  const list = useRef<HTMLDivElement>(null);

  const place = useCallback(() => {
    const anchor = trigger.current;
    const box = list.current;
    if (!anchor || !box) return;
    const rect = anchor.getBoundingClientRect();
    if (rect.bottom < 0 || rect.top > window.innerHeight) {
      close();
      return;
    }
    const below = window.innerHeight - rect.bottom - GAP;
    const above = rect.top - GAP;
    const flip = below < 180 && above > below;
    const width = Math.max(rect.width, minWidth);
    box.style.width = `${width}px`;
    box.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - width - 8))}px`;
    box.style.maxHeight = `${Math.max(120, Math.min(MAX_HEIGHT, flip ? above : below))}px`;
    if (flip) {
      box.style.top = "auto";
      box.style.bottom = `${window.innerHeight - rect.top + GAP}px`;
    } else {
      box.style.bottom = "auto";
      box.style.top = `${rect.bottom + GAP}px`;
    }
  }, [close, minWidth]);

  useEffect(() => {
    const box = list.current;
    if (!box || typeof box.showPopover !== "function") return;
    const shown = box.matches(":popover-open");
    if (open && !shown) {
      box.showPopover();
      place();
    } else if (!open && shown) box.hidePopover();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const again = () => place();
    window.addEventListener("scroll", again, { capture: true, passive: true });
    window.addEventListener("resize", again);
    return () => {
      window.removeEventListener("scroll", again, { capture: true });
      window.removeEventListener("resize", again);
    };
  }, [open, place]);

  return { trigger, list, place };
}

/** Every word typed has to turn up somewhere in the name. */
export const matches = (name: string, query: string) => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = name.toLowerCase();
  return words.every((word) => hay.includes(word));
};

/** Best suggestions first: the label starts with what was typed, then a word in the label
 *  starts with it, then the rest. The given order is kept inside each group. */
export function rankMatches<T extends { label: string }>(hits: T[], query: string): T[] {
  const typed = query.trim().toLowerCase();
  if (!typed) return hits;
  const rankOf = (option: T) => {
    const label = option.label.toLowerCase();
    if (label.startsWith(typed)) return 0;
    if (label.split(/\s+/).some((word) => word.startsWith(typed))) return 1;
    return 2;
  };
  return hits
    .map((option, at) => ({ option, at, rank: rankOf(option) }))
    .sort((a, b) => a.rank - b.rank || a.at - b.at)
    .map((entry) => entry.option);
}
