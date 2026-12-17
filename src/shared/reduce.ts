import { ensureAttendanceSlide } from "./attendance";
import {
  LINE_STROKE_DEFAULT,
  MAX_ADVANCE_SECONDS,
  MAX_BOXES_PER_SLIDE,
  MIN_ADVANCE_SECONDS,
  SLIDE_POINTS,
  clampLineStroke,
  clampFontWeight,
  clampIndex,
  isMediaUrl,
  isSafeFontFamily,
  isShapeKind,
  SHAPE_KINDS,
  SHAPE_LABELS,
  shapeLabel,
  visibleSlides,
  type BoxPatch,
  type ClientMessage,
  type RoomState,
  type Slide,
  type TemplateSlide,
  type TextBox,
} from "./types";

const MAX_SLIDES = 60;
const MAX_BOXES = MAX_BOXES_PER_SLIDE;

function watchingId(state: RoomState): string | undefined {
  return visibleSlides(state.deck)[state.index]?.id;
}

function restoreWatching(state: RoomState, id: string | undefined, fallbackIndex: number) {
  if (!id) {
    state.index = clampIndex(state.deck, fallbackIndex);
    return;
  }
  const index = visibleSlides(state.deck).findIndex((slide) => slide.id === id);
  state.index = index === -1 ? clampIndex(state.deck, fallbackIndex) : index;
}

function clampUnit(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

/** Whole seconds for autoplay. Returns null for anything that is not a usable duration. */
export function sanitizeSeconds(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(MAX_ADVANCE_SECONDS, Math.max(MIN_ADVANCE_SECONDS, Math.round(value)));
}

function normalizeRotation(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  const wrapped = ((value % 360) + 360) % 360;
  return wrapped > 180 ? wrapped - 360 : wrapped;
}

function cropInset(value: unknown): number {
  return clampUnit(typeof value === "number" ? value : 0, 0, 0.45);
}

function fitFrame(frame: Pick<TextBox, "x" | "y" | "w" | "h">): Pick<TextBox, "x" | "y" | "w" | "h"> {
  const w = clampUnit(frame.w, 0.04, 1);
  const h = clampUnit(frame.h, 0.03, 1);
  const x = clampUnit(frame.x, 0, 1 - w);
  const y = clampUnit(frame.y, 0, 1 - h);
  return { x, y, w, h };
}

function sanitizeBox(box: TextBox): TextBox | null {
  if (!box || typeof box.id !== "string" || !/^[\w-]{1,40}$/.test(box.id)) return null;
  const frame = fitFrame(box);
  const points = clampUnit(box.fontSize * SLIDE_POINTS, 8, SLIDE_POINTS);
  const color = /^#[0-9a-fA-F]{6}$/.test(box.color) ? box.color : "#FFFFFF";
  const align = box.align === "left" || box.align === "right" ? box.align : "center";
  const anchor = box.anchor === "start" || box.anchor === "end" ? box.anchor : "center";
  const fontFamily = isSafeFontFamily(box.fontFamily)
    ? box.fontFamily.trim()
    : "Visby CF Extra Bold";
  const cleaned: TextBox = {
    ...box,
    ...frame,
    name: typeof box.name === "string" ? box.name.slice(0, 80) : "Text",
    text: typeof box.text === "string" ? box.text.slice(0, 800) : "",
    fontFamily,
    fontSize: points / SLIDE_POINTS,
    color,
    align,
    anchor,
    italic: Boolean(box.italic),
    padTop: clampUnit(box.padTop ?? 0, 0, 0.2),
    padRight: clampUnit(box.padRight ?? 0, 0, 0.2),
    padBottom: clampUnit(box.padBottom ?? 0, 0, 0.2),
    padLeft: clampUnit(box.padLeft ?? 0, 0, 0.2),
  };
  if (typeof box.groupId === "string" && /^[\w-]{1,40}$/.test(box.groupId)) cleaned.groupId = box.groupId;
  else delete cleaned.groupId;
  const weight = clampFontWeight(box.fontWeight);
  if (weight !== null && weight !== 400) cleaned.fontWeight = weight;
  else delete cleaned.fontWeight;
  if (box.locked === true) {
    cleaned.locked = true;
    delete cleaned.positionLocked;
  } else {
    delete cleaned.locked;
    if (box.positionLocked === true) cleaned.positionLocked = true;
    else delete cleaned.positionLocked;
  }
  if (box.kind === "image") {
    if (typeof box.src !== "string" || !isMediaUrl(box.src)) return null;
    cleaned.kind = "image";
    cleaned.src = box.src;
    cleaned.fit = box.fit === "contain" ? "contain" : "cover";
    if (box.tint === "white" || box.tint === "black") cleaned.tint = box.tint;
    else delete cleaned.tint;
    delete cleaned.shape;
    delete cleaned.cornerRadius;
    delete cleaned.strokeWidth;
    cleaned.aspect = clampUnit(typeof box.aspect === "number" ? box.aspect : 16 / 9, 0.1, 10);
    cleaned.rotation = normalizeRotation(box.rotation);
    cleaned.flipX = Boolean(box.flipX);
    cleaned.flipY = Boolean(box.flipY);
    cleaned.opacity = clampUnit(typeof box.opacity === "number" ? box.opacity : 1, 0, 1);
    cleaned.cropTop = cropInset(box.cropTop);
    cleaned.cropRight = cropInset(box.cropRight);
    cleaned.cropBottom = cropInset(box.cropBottom);
    cleaned.cropLeft = cropInset(box.cropLeft);
    cleaned.text = "";
    cleaned.padTop = 0;
    cleaned.padRight = 0;
    cleaned.padBottom = 0;
    cleaned.padLeft = 0;
    return cleaned;
  }
  if (box.kind === "shape") {
    cleaned.kind = "shape";
    cleaned.shape = isShapeKind(box.shape) ? box.shape : "rect";
    cleaned.name = typeof box.name === "string" && box.name.trim() ? box.name.slice(0, 80) : "Shape";
    cleaned.opacity = clampUnit(typeof box.opacity === "number" ? box.opacity : 1, 0, 1);
    cleaned.cornerRadius = clampUnit(typeof box.cornerRadius === "number" ? box.cornerRadius : 0, 0, 0.5);
    if (cleaned.shape === "line") cleaned.strokeWidth = clampLineStroke(box.strokeWidth);
    else delete cleaned.strokeWidth;
    cleaned.text = "";
    cleaned.padTop = 0;
    cleaned.padRight = 0;
    cleaned.padBottom = 0;
    cleaned.padLeft = 0;
    delete cleaned.src;
    delete cleaned.fit;
    delete cleaned.tint;
    delete cleaned.aspect;
    delete cleaned.rotation;
    delete cleaned.flipX;
    delete cleaned.flipY;
    delete cleaned.cropTop;
    delete cleaned.cropRight;
    delete cleaned.cropBottom;
    delete cleaned.cropLeft;
    return cleaned;
  }
  delete cleaned.kind;
  delete cleaned.shape;
  delete cleaned.cornerRadius;
  delete cleaned.strokeWidth;
  delete cleaned.src;
  delete cleaned.fit;
  delete cleaned.tint;
  delete cleaned.aspect;
  delete cleaned.rotation;
  delete cleaned.flipX;
  delete cleaned.flipY;
  delete cleaned.opacity;
  delete cleaned.cropTop;
  delete cleaned.cropRight;
  delete cleaned.cropBottom;
  delete cleaned.cropLeft;
  return cleaned;
}

function sanitizeSlide(slide: Slide): Slide | null {
  if (!slide || typeof slide.id !== "string" || !/^[\w-]{1,40}$/.test(slide.id)) return null;
  const boxes = Array.isArray(slide.boxes) ? slide.boxes.slice(0, MAX_BOXES).map(sanitizeBox) : [];
  const cleaned: Slide = {
    id: slide.id,
    ...(slide.kind === "attendance" ? { kind: "attendance" as const } : {}),
    hidden: Boolean(slide.hidden),
    background: typeof slide.background === "string" && isMediaUrl(slide.background) ? slide.background : null,
    boxes: boxes.filter((box): box is TextBox => box !== null),
  };
  if (typeof slide.backgroundColor === "string" && /^#[0-9a-fA-F]{6}$/.test(slide.backgroundColor)) {
    cleaned.backgroundColor = slide.backgroundColor;
  }
  if (slide.backgroundTint === "white" || slide.backgroundTint === "black") {
    cleaned.backgroundTint = slide.backgroundTint;
  }
  const seconds = sanitizeSeconds(slide.advanceSeconds);
  if (seconds !== null) cleaned.advanceSeconds = seconds;
  if (typeof slide.sponsor === "boolean") cleaned.sponsor = slide.sponsor;
  return cleaned;
}

export function applyBoxPatch(box: TextBox, patch: BoxPatch) {
  if (typeof patch.text === "string" && box.kind !== "image" && box.kind !== "shape") {
    box.text = patch.text.slice(0, 800);
  }
  if (isSafeFontFamily(patch.fontFamily)) {
    box.fontFamily = patch.fontFamily.trim();
  }
  if (typeof patch.fontSize === "number") {
    box.fontSize = clampUnit(patch.fontSize * SLIDE_POINTS, 8, SLIDE_POINTS) / SLIDE_POINTS;
  }
  if (typeof patch.color === "string" && /^#[0-9a-fA-F]{6}$/.test(patch.color)) box.color = patch.color;
  if (patch.align === "left" || patch.align === "center" || patch.align === "right") box.align = patch.align;
  if (patch.anchor === "start" || patch.anchor === "center" || patch.anchor === "end") box.anchor = patch.anchor;
  if (typeof patch.italic === "boolean") box.italic = patch.italic;
  const weight = clampFontWeight(patch.fontWeight);
  if (weight !== null) {
    if (weight === 400) delete box.fontWeight;
    else box.fontWeight = weight;
  }
  if (typeof patch.locked === "boolean") {
    box.locked = patch.locked;
    if (patch.locked) delete box.positionLocked;
  }
  if (typeof patch.positionLocked === "boolean") {
    if (!box.locked && patch.positionLocked) box.positionLocked = true;
    else delete box.positionLocked;
  }
  if (typeof patch.padTop === "number") box.padTop = clampUnit(patch.padTop, 0, 0.2);
  if (typeof patch.padRight === "number") box.padRight = clampUnit(patch.padRight, 0, 0.2);
  if (typeof patch.padBottom === "number") box.padBottom = clampUnit(patch.padBottom, 0, 0.2);
  if (typeof patch.padLeft === "number") box.padLeft = clampUnit(patch.padLeft, 0, 0.2);
  if (patch.groupId === null) delete box.groupId;
  else if (typeof patch.groupId === "string" && /^[\w-]{1,40}$/.test(patch.groupId)) {
    box.groupId = patch.groupId;
  }
  if (box.kind === "image") {
    if (patch.fit === "cover" || patch.fit === "contain") box.fit = patch.fit;
    if (patch.tint === null) delete box.tint;
    else if (patch.tint === "white" || patch.tint === "black") box.tint = patch.tint;
    if (typeof patch.rotation === "number" && Number.isFinite(patch.rotation)) {
      box.rotation = normalizeRotation(patch.rotation);
    }
    if (typeof patch.flipX === "boolean") box.flipX = patch.flipX;
    if (typeof patch.flipY === "boolean") box.flipY = patch.flipY;
    if (typeof patch.opacity === "number" && Number.isFinite(patch.opacity)) {
      box.opacity = clampUnit(patch.opacity, 0, 1);
    }
    if (typeof patch.cropTop === "number") box.cropTop = cropInset(patch.cropTop);
    if (typeof patch.cropRight === "number") box.cropRight = cropInset(patch.cropRight);
    if (typeof patch.cropBottom === "number") box.cropBottom = cropInset(patch.cropBottom);
    if (typeof patch.cropLeft === "number") box.cropLeft = cropInset(patch.cropLeft);
  }
  if (box.kind === "shape") {
    const defaultNames = new Set<string>([
      "Shape",
      "Rounded rectangle",
      ...SHAPE_KINDS.map((kind) => SHAPE_LABELS[kind]),
    ]);
    const autoNamed = !box.name || defaultNames.has(box.name);
    if (isShapeKind(patch.shape)) {
      box.shape = patch.shape;
      if (box.shape === "line" && typeof box.strokeWidth !== "number") {
        box.strokeWidth = LINE_STROKE_DEFAULT;
      }
    }
    if (typeof patch.cornerRadius === "number" && Number.isFinite(patch.cornerRadius)) {
      box.cornerRadius = clampUnit(patch.cornerRadius, 0, 0.5);
    }
    if (box.shape === "line") {
      if (typeof patch.strokeWidth === "number" && Number.isFinite(patch.strokeWidth)) {
        box.strokeWidth = clampLineStroke(patch.strokeWidth);
      }
      if (typeof box.strokeWidth !== "number") box.strokeWidth = LINE_STROKE_DEFAULT;
    } else {
      delete box.strokeWidth;
    }
    if (typeof patch.opacity === "number" && Number.isFinite(patch.opacity)) {
      box.opacity = clampUnit(patch.opacity, 0, 1);
    }
    if (autoNamed) box.name = shapeLabel(box.shape ?? "rect", box.cornerRadius ?? 0);
  }
  if (patch.x !== undefined || patch.y !== undefined || patch.w !== undefined || patch.h !== undefined) {
    Object.assign(
      box,
      fitFrame({
        x: patch.x ?? box.x,
        y: patch.y ?? box.y,
        w: patch.w ?? box.w,
        h: patch.h ?? box.h,
      }),
    );
  }
}

export function reduce(state: RoomState, message: ClientMessage): RoomState {
  const next = structuredClone(state);
  next.rev += 1;

  if (message.type === "text") {
    const box = findBox(next, message.slideId, message.boxId);
    if (
      !box ||
      box.locked ||
      box.kind === "image" ||
      box.kind === "shape" ||
      typeof message.text !== "string"
    ) {
      return state;
    }
    box.text = message.text.slice(0, 800);
    return next;
  }

  if (message.type === "updateBox") {
    const box = findBox(next, message.slideId, message.boxId);
    if (!box || !message.patch) return state;
    if (box.locked && Object.keys(message.patch).some((key) => key !== "locked")) return state;
    if (
      box.positionLocked &&
      ["x", "y", "w", "h"].some((key) => key in message.patch)
    ) {
      return state;
    }
    applyBoxPatch(box, message.patch);
    return next;
  }

  if (message.type === "addBox") {
    const slide = next.deck.slides.find((item) => item.id === message.slideId);
    const box = sanitizeBox(message.box);
    if (!slide || !box || slide.boxes.length >= MAX_BOXES || slide.boxes.some((item) => item.id === box.id)) {
      return state;
    }
    slide.boxes.push(box);
    return next;
  }

  if (message.type === "deleteBox") {
    const slide = next.deck.slides.find((item) => item.id === message.slideId);
    const target = slide?.boxes.find((item) => item.id === message.boxId);
    if (!slide || !target || target.locked) return state;
    const before = slide.boxes.length;
    slide.boxes = slide.boxes.filter((item) => item.id !== message.boxId);
    return slide.boxes.length === before ? state : next;
  }

  if (message.type === "reorderBox") {
    const slide = next.deck.slides.find((item) => item.id === message.slideId);
    const from = slide?.boxes.findIndex((item) => item.id === message.boxId) ?? -1;
    if (!slide || from === -1 || !Number.isInteger(message.toIndex)) return state;
    const moving = slide.boxes[from];
    if (moving.locked) return state;
    const [box] = slide.boxes.splice(from, 1);
    const to = Math.min(slide.boxes.length, Math.max(0, message.toIndex));
    if (to === from) return state;
    slide.boxes.splice(to, 0, box);
    return next;
  }

  if (message.type === "index") {
    next.index = clampIndex(next.deck, message.index);
    if (next.hold) next.heldIndex = next.index;
    return next;
  }

  if (message.type === "hold") {
    if (message.hold && !next.hold) {
      next.hold = true;
      next.heldDeck = structuredClone(next.deck);
      next.heldIndex = next.index;
    } else if (!message.hold && next.hold) {
      next.hold = false;
      next.heldDeck = null;
    } else {
      return state;
    }
    return next;
  }

  if (message.type === "visibility") {
    const slide = next.deck.slides.find((item) => item.id === message.slideId);
    if (!slide || slide.hidden === message.hidden) return state;
    const previous = watchingId(next);
    const previousIndex = next.index;
    slide.hidden = message.hidden;
    restoreWatching(next, previous === slide.id ? undefined : previous, previousIndex);
    return next;
  }

  if (message.type === "autoplay") {
    if (typeof message.autoplay !== "boolean" || next.autoplay === message.autoplay) return state;
    next.autoplay = message.autoplay;
    return next;
  }

  if (message.type === "deckTiming") {
    const seconds = sanitizeSeconds(message.seconds);
    if (seconds === null || next.deck.advanceSeconds === seconds) return state;
    next.deck.advanceSeconds = seconds;
    return next;
  }

  if (message.type === "slideTiming") {
    const slide = next.deck.slides.find((item) => item.id === message.slideId);
    if (!slide) return state;
    const seconds = sanitizeSeconds(message.seconds);
    if (seconds === null) {
      if (slide.advanceSeconds === undefined) return state;
      delete slide.advanceSeconds;
    } else {
      if (slide.advanceSeconds === seconds) return state;
      slide.advanceSeconds = seconds;
    }
    return next;
  }

  if (message.type === "sponsor") {
    const slide = next.deck.slides.find((item) => item.id === message.slideId);
    if (!slide) return state;
    if (message.sponsor === null || message.sponsor === undefined) {
      if (slide.sponsor === undefined) return state;
      delete slide.sponsor;
      return next;
    }
    if (typeof message.sponsor !== "boolean" || slide.sponsor === message.sponsor) return state;
    slide.sponsor = message.sponsor;
    return next;
  }

  if (message.type === "insertSlide") {
    if (next.deck.slides.length >= MAX_SLIDES) return state;
    if (message.slide?.kind === "attendance") return state;
    const slide = sanitizeSlide(message.slide);
    if (!slide || next.deck.slides.some((item) => item.id === slide.id)) return state;
    const previous = watchingId(next);
    const at = next.deck.slides.findIndex((item) => item.id === message.afterId);
    next.deck.slides.splice(at === -1 ? next.deck.slides.length : at + 1, 0, slide);
    restoreWatching(next, previous, next.index);
    return next;
  }

  if (message.type === "deleteSlide") {
    const target = next.deck.slides.find((slide) => slide.id === message.slideId);
    if (!target || target.kind === "attendance" || next.deck.slides.length <= 1) return state;
    const previous = watchingId(next);
    const previousIndex = next.index;
    const before = next.deck.slides.length;
    next.deck.slides = next.deck.slides.filter((item) => item.id !== message.slideId);
    if (next.deck.slides.length === before) return state;
    restoreWatching(next, previous === message.slideId ? undefined : previous, previousIndex);
    return next;
  }

  if (message.type === "setDeck") {
    const slides = sanitizeSlides(message.slides);
    if (slides.length === 0) return state;
    const previous = watchingId(next);
    next.deck.slides = slides;
    restoreWatching(next, previous, next.index);
    return next;
  }

  const from = next.deck.slides.findIndex((item) => item.id === message.slideId);
  if (from === -1 || from === message.toIndex || !Number.isInteger(message.toIndex)) return state;
  const moving = next.deck.slides[from];
  if (moving.kind === "attendance") return state;
  const previous = watchingId(next);
  const [moved] = next.deck.slides.splice(from, 1);
  const first = next.deck.slides[0];
  const minimum = first?.kind === "attendance" ? 1 : 0;
  const dest = Math.min(next.deck.slides.length, Math.max(minimum, message.toIndex));
  next.deck.slides.splice(dest, 0, moved);
  restoreWatching(next, previous, next.index);
  return next;
}

function findBox(state: RoomState, slideId: string, boxId: string): TextBox | undefined {
  return state.deck.slides.find((slide) => slide.id === slideId)?.boxes.find((box) => box.id === boxId);
}

function sanitizeTemplateSlide(slide: Slide): TemplateSlide | null {
  const clean = sanitizeSlide(slide);
  if (!clean) return null;
  const candidate = (slide as Partial<TemplateSlide>).name;
  const rawName = typeof candidate === "string" ? candidate : "";
  const name = rawName.replace(/\s+/g, " ").trim().slice(0, 60) || "Slide style";
  const style: TemplateSlide = {
    id: clean.id,
    name,
    background: clean.background,
    boxes: clean.boxes,
  };
  if (clean.backgroundColor) style.backgroundColor = clean.backgroundColor;
  if (clean.backgroundTint) style.backgroundTint = clean.backgroundTint;
  return style;
}

export function sanitizeTemplateSlides(list: unknown): TemplateSlide[] {
  if (!Array.isArray(list)) return [];
  const styles: TemplateSlide[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, MAX_SLIDES)) {
    const style = sanitizeTemplateSlide(item as Slide);
    if (!style || seen.has(style.id)) continue;
    seen.add(style.id);
    styles.push(style);
  }
  return styles;
}

export function sanitizeSlides(list: unknown): Slide[] {
  if (!Array.isArray(list)) return [];
  const slides: Slide[] = [];
  const seen = new Set<string>();
  for (const item of list.slice(0, MAX_SLIDES)) {
    const slide = sanitizeSlide(item as Slide);
    if (!slide || seen.has(slide.id)) continue;
    seen.add(slide.id);
    slides.push(slide);
  }
  return ensureAttendanceSlide(slides);
}

export function sanitizeTitle(value: unknown): string {
  if (typeof value !== "string") return "Untitled";
  const title = value.replace(/\s+/g, " ").trim().slice(0, 120);
  return title || "Untitled";
}
