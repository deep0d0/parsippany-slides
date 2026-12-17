import { isImageBox, isShapeBox } from "../shared/types";
import type {
  Slide,
  SlideTemplate,
  TemplateLibrary,
  TemplateSlide,
  TextBox,
} from "../shared/types";
import { newId } from "./ids";

export type MediaDesign = {
  background: string | null;
  boxes: TextBox[];
};

export function mediaRefsOf(design: MediaDesign): string[] {
  const refs = new Set<string>();
  if (design.background) refs.add(design.background);
  for (const box of design.boxes) {
    if (box.kind === "image" && typeof box.src === "string" && box.src) refs.add(box.src);
  }
  return [...refs];
}

/** Replace media links with the copy returned by /media/copy. */
export function rewriteMediaRefs<T extends MediaDesign>(
  design: T,
  map: Record<string, string>,
): T {
  const next = structuredClone(design);
  if (next.background && map[next.background]) next.background = map[next.background];
  for (const box of next.boxes) {
    if (box.kind === "image" && typeof box.src === "string" && map[box.src]) {
      box.src = map[box.src];
    }
  }
  return next;
}

async function copyMedia(url: string, srcs: string[]): Promise<Record<string, string>> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ srcs }),
  });
  const data = (await response.json().catch(() => null)) as
    | { map?: Record<string, string>; error?: string }
    | null;
  if (!response.ok) throw new Error(data?.error || "Could not copy the images.");
  return data?.map ?? {};
}

export function copyMediaForDeck(fileId: string, srcs: string[]): Promise<Record<string, string>> {
  if (srcs.length === 0) return Promise.resolve({});
  return copyMedia(`/api/files/${fileId}/media/copy`, srcs);
}

export function copyMediaForTemplate(
  templateId: string,
  srcs: string[],
): Promise<Record<string, string>> {
  if (srcs.length === 0) return Promise.resolve({});
  return copyMedia(`/api/templates/${templateId}/media/copy`, srcs);
}

/** Make a new slide from a template style. The template's text is the starting text. */
export function slideFromTemplate(style: TemplateSlide): Slide {
  const slide: Slide = {
    id: newId("s"),
    hidden: false,
    background: style.background,
    boxes: style.boxes.map((box) => ({ ...structuredClone(box), id: newId("b") })),
  };
  if (style.backgroundColor) slide.backgroundColor = style.backgroundColor;
  if (style.backgroundTint) slide.backgroundTint = style.backgroundTint;
  return slide;
}

/**
 * Overwrite one slide's background and boxes with a template style. Unlocked
 * text boxes take the slide's existing text in order. Locked template text
 * boxes keep their own text. Hidden, sponsor, timing, and id stay the same.
 */
export function applyTemplateStyle(current: Slide, style: TemplateSlide): Slide {
  const existingText = current.boxes
    .filter((box) => !isImageBox(box) && !isShapeBox(box) && !box.locked)
    .map((box) => box.text);
  let textIndex = 0;
  const boxes = style.boxes.map((box) => {
    const copy = { ...structuredClone(box), id: newId("b") };
    if (!isImageBox(copy) && !isShapeBox(copy) && !copy.locked) {
      if (textIndex < existingText.length) copy.text = existingText[textIndex];
      textIndex += 1;
    }
    return copy;
  });
  const next: Slide = {
    id: current.id,
    hidden: current.hidden,
    background: style.background,
    boxes,
  };
  if (style.backgroundColor) next.backgroundColor = style.backgroundColor;
  if (style.backgroundTint) next.backgroundTint = style.backgroundTint;
  if (current.kind) next.kind = current.kind;
  if (current.advanceSeconds !== undefined) next.advanceSeconds = current.advanceSeconds;
  if (typeof current.sponsor === "boolean") next.sponsor = current.sponsor;
  return next;
}

/** Capture the current slide's full design as a new template style. */
export function templateStyleFromSlide(slide: Slide, name: string): TemplateSlide {
  const style: TemplateSlide = {
    id: newId("ts"),
    name: name.replace(/\s+/g, " ").trim().slice(0, 60) || "Slide style",
    background: slide.background,
    boxes: slide.boxes.map((box) => ({ ...structuredClone(box), id: newId("b") })),
  };
  if (slide.backgroundColor) style.backgroundColor = slide.backgroundColor;
  if (slide.backgroundTint) style.backgroundTint = slide.backgroundTint;
  return style;
}

export function duplicateTemplateStyle(style: TemplateSlide): TemplateSlide {
  return {
    ...structuredClone(style),
    id: newId("ts"),
    name: `${style.name} copy`.slice(0, 60),
    boxes: style.boxes.map((box) => ({ ...structuredClone(box), id: newId("b") })),
  };
}

async function readAnswer<T>(response: Response, fallback: string): Promise<T> {
  const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!response.ok || !data) throw new Error(data?.error || fallback);
  return data;
}

export async function fetchTemplates(): Promise<TemplateLibrary> {
  const response = await fetch("/api/templates");
  return readAnswer<TemplateLibrary>(response, "Could not load templates.");
}

export async function createTemplate(body: {
  name?: string;
  slidePoints?: number;
  slides?: TemplateSlide[];
}): Promise<SlideTemplate> {
  const response = await fetch("/api/templates", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return readAnswer<SlideTemplate>(response, "Could not create that template.");
}

export async function updateTemplate(
  id: string,
  body: { name?: string; slidePoints?: number; slides?: TemplateSlide[] },
): Promise<SlideTemplate> {
  const response = await fetch(`/api/templates/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return readAnswer<SlideTemplate>(response, "Could not save that template.");
}

export async function deleteTemplate(id: string): Promise<void> {
  const response = await fetch(`/api/templates/${id}`, { method: "DELETE" });
  await readAnswer<{ ok?: boolean }>(response, "Could not delete that template.");
}

export async function setDefaultTemplate(id: string | null): Promise<TemplateLibrary> {
  const response = await fetch("/api/templates/default", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return readAnswer<TemplateLibrary>(response, "Could not change the default template.");
}
