export type TextAlign = "left" | "center" | "right";
export type TextAnchor = "start" | "center" | "end";

/** Slide height of an imported deck, in points. Font sizes are stored as a fraction of this. */
export const SLIDE_POINTS = 2160;
export const SLIDE_ASPECT = 16 / 9;
export const DEFAULT_ADVANCE_SECONDS = 8;
export const MIN_ADVANCE_SECONDS = 1;
export const MAX_ADVANCE_SECONDS = 600;
export const MAX_MEDIA_BYTES = 20_000_000;
export const MAX_FONT_BYTES = 20_000_000;
export const MAX_BOXES_PER_SLIDE = 40;
/** Base page color when a slide has no art or solid fill. Keep in sync with .slide in styles.css. */
export const SLIDE_BACKGROUND = "#141416";
export type ImageFit = "cover" | "contain";
export type ImageTint = "white" | "black";
export type ShapeKind = "rect" | "ellipse" | "triangle" | "diamond" | "arrow" | "line";
export const SHAPE_KINDS: readonly ShapeKind[] = ["rect", "ellipse", "triangle", "diamond", "arrow", "line"];
export const LINE_STROKE_MIN_POINTS = 1;
export const LINE_STROKE_MAX_POINTS = 96;
export const LINE_STROKE_DEFAULT = 12 / SLIDE_POINTS;
export const LINE_STROKE_MIN = LINE_STROKE_MIN_POINTS / SLIDE_POINTS;
export const LINE_STROKE_MAX = LINE_STROKE_MAX_POINTS / SLIDE_POINTS;

export function clampLineStroke(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return LINE_STROKE_DEFAULT;
  return Math.min(LINE_STROKE_MAX, Math.max(LINE_STROKE_MIN, value));
}

export function isShapeKind(value: unknown): value is ShapeKind {
  return typeof value === "string" && (SHAPE_KINDS as readonly string[]).includes(value);
}

export const SHAPE_LABELS: Record<ShapeKind, string> = {
  rect: "Rectangle",
  ellipse: "Ellipse",
  triangle: "Triangle",
  diamond: "Diamond",
  arrow: "Arrow",
  line: "Line",
};

export function shapeLabel(shape: ShapeKind, cornerRadius = 0): string {
  return shape === "rect" && cornerRadius > 0 ? "Rounded rectangle" : SHAPE_LABELS[shape];
}

export const FONT_FAMILIES = [
  "Visby CF Thin",
  "Visby CF Light",
  "Visby CF",
  "Visby CF Medium",
  "Visby CF Demi Bold",
  "Visby CF Bold",
  "Visby CF Extra Bold",
  "Visby CF Heavy",
] as const;

/** Font family names are plain names. Reject quotes and CSS punctuation. */
export function isSafeFontFamily(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const name = value.trim();
  return name.length > 0 && name.length <= 60 && /^[A-Za-z0-9][A-Za-z0-9 ._&()'-]*$/.test(name);
}

export const FONT_WEIGHT_OPTIONS = [
  { value: 100, label: "Thin" },
  { value: 200, label: "Extra Light" },
  { value: 300, label: "Light" },
  { value: 400, label: "Regular" },
  { value: 500, label: "Medium" },
  { value: 600, label: "Semi Bold" },
  { value: 700, label: "Bold" },
  { value: 800, label: "Extra Bold" },
  { value: 900, label: "Black" },
] as const;

export function clampFontWeight(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.min(900, Math.max(100, Math.round(value)));
}

export function fontWeightLabel(value: number): string {
  const weight = Math.round(value);
  return FONT_WEIGHT_OPTIONS.find((option) => option.value === weight)?.label ?? String(weight);
}

/** CSS font-style keyword for italic text boxes. */
export function fontStyleKeyword(italic: boolean | undefined): "italic" | "normal" {
  return italic ? "italic" : "normal";
}

export type TextBox = {
  id: string;
  name: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  align: TextAlign;
  anchor: TextAnchor;
  italic?: boolean;
  /** 100–900 for variable fonts. Missing means 400. */
  fontWeight?: number;
  padTop: number;
  padRight: number;
  padBottom: number;
  padLeft: number;
  kind?: "text" | "image" | "shape";
  /** Prevent edits, movement, resizing, and deletion from the editor. */
  locked?: boolean;
  /** Prevent movement and resizing while leaving content editable. */
  positionLocked?: boolean;
  src?: string;
  fit?: ImageFit;
  /** Image-only: render the artwork as a solid white or black silhouette. */
  tint?: ImageTint;
  aspect?: number;
  /** Image-only: clockwise rotation in degrees. */
  rotation?: number;
  /** Image-only: mirror across the vertical or horizontal axis. */
  flipX?: boolean;
  flipY?: boolean;
  /** Image and shape only: 0–1. */
  opacity?: number;
  /** Shape-only: geometry. */
  shape?: ShapeKind;
  /** Shape-only: corner radius as a fraction of the shorter side, 0–0.5. */
  cornerRadius?: number;
  /** Line shape only: stroke thickness as a fraction of the slide height. */
  strokeWidth?: number;
  /** Objects with the same group ID select and move as one. */
  groupId?: string;
  /** Image-only: source crop insets, each 0–0.45. */
  cropTop?: number;
  cropRight?: number;
  cropBottom?: number;
  cropLeft?: number;
};

export type BoxPatch = Partial<
  Pick<
    TextBox,
    | "x"
    | "y"
    | "w"
    | "h"
    | "text"
    | "fontFamily"
    | "fontSize"
    | "color"
    | "align"
    | "anchor"
    | "italic"
    | "fontWeight"
    | "locked"
    | "positionLocked"
    | "fit"
    | "rotation"
    | "flipX"
    | "flipY"
    | "opacity"
    | "shape"
    | "cornerRadius"
    | "strokeWidth"
    | "cropTop"
    | "cropRight"
    | "cropBottom"
    | "cropLeft"
    | "padTop"
    | "padRight"
    | "padBottom"
    | "padLeft"
  >
> & { tint?: ImageTint | null; groupId?: string | null };

export type Slide = {
  id: string;
  /** Special fixed slides, such as the weekly attendance slide. */
  kind?: "attendance";
  hidden: boolean;
  background: string | null;
  /** Solid fill behind the background image, as #RRGGBB. */
  backgroundColor?: string;
  /** Render an SVG background as a solid silhouette. */
  backgroundTint?: ImageTint;
  /** Paint order, bottom to top. The layers panel edits this order. */
  boxes: TextBox[];
  /** Seconds this slide stays up during autoplay. Missing means the deck default. */
  advanceSeconds?: number;
  /**
   * Sponsorship digest override. Missing means automatic: the slide is included
   * when its text mentions "sponsor". True forces it in, false keeps it out.
   */
  sponsor?: boolean;
};

export type Deck = {
  id: string;
  title: string;
  seedRevision: number;
  slidePoints?: number;
  /** Default seconds per slide during autoplay. Missing means DEFAULT_ADVANCE_SECONDS. */
  advanceSeconds?: number;
  slides: Slide[];
};

/** One reusable slide style. Locked text boxes keep their own text when the style is applied. */
export type TemplateSlide = {
  id: string;
  name: string;
  background: string | null;
  backgroundColor?: string;
  backgroundTint?: ImageTint;
  boxes: TextBox[];
};

export type SlideTemplate = {
  id: string;
  name: string;
  slidePoints?: number;
  slides: TemplateSlide[];
  updatedAt: number;
};

export type TemplateLibrary = {
  defaultTemplateId: string | null;
  templates: SlideTemplate[];
};

export type UploadedFont = {
  id: string;
  family: string;
  file: string;
  format: "truetype" | "opentype" | "woff" | "woff2";
  style: "normal" | "italic";
  /** Weight axis range of a variable font, when present. */
  weightMin?: number;
  weightMax?: number;
  /** The font has an ital axis, so one file also covers italic text. */
  italicAxis?: boolean;
  size: number;
  uploadedAt: number;
};

export function variableWeightRange(
  font: Pick<UploadedFont, "weightMin" | "weightMax">,
): [number, number] | null {
  if (typeof font.weightMin !== "number" || typeof font.weightMax !== "number") return null;
  if (!(font.weightMax > font.weightMin)) return null;
  return [font.weightMin, font.weightMax];
}

export type FontLibrary = {
  builtIn: string[];
  uploaded: UploadedFont[];
};

export type RoomState = {
  fileId: string;
  deck: Deck;
  index: number;
  hold: boolean;
  autoplay: boolean;
  heldDeck: Deck | null;
  heldIndex: number;
  rev: number;
};

export type SavedFile = {
  id: string;
  title: string;
  updated: number;
  slides: number;
  archived: boolean;
};

export type TelegramStatus = {
  enabled: boolean;
  tokenSet: boolean;
  chatId: string;
  chatTitle: string;
  messageCount: number;
  lastSyncedAt: number;
  lastContentAt: number;
  lastError: string;
  nextRunAt: number;
  digest: string;
  tagged: number;
  visible: number;
  inboxPolling: boolean;
  inboxLastError: string;
  inboxLastSuccessAt: number;
};

export type ApprovalStatus = "pending" | "approved" | "trashed";

/** A Telegram image waiting for the AV team to accept or trash it. */
export type ApprovalSubmission = {
  id: string;
  src: string;
  fileName: string;
  mime: string;
  submittedAt: number;
  status: ApprovalStatus;
  senderName: string;
  senderUsername: string;
  caption?: string;
  reviewedAt?: number;
  notifyError?: string;
};

export type ApprovalQueue = {
  pending: ApprovalSubmission[];
  reviewed: ApprovalSubmission[];
};

export function isMediaUrl(value: string): boolean {
  return /^\/media\/[\w.-]{1,80}$/.test(value) || /^\/api\/media\/[\w-]{1,40}\/[\w.-]{1,80}$/.test(value);
}

export function isImageBox(box: TextBox): box is TextBox & { kind: "image"; src: string; fit: ImageFit } {
  return box.kind === "image" && typeof box.src === "string" && isMediaUrl(box.src);
}

export function isShapeBox(box: TextBox): box is TextBox & { kind: "shape"; shape: ShapeKind } {
  return box.kind === "shape" && isShapeKind(box.shape);
}

export function isSvgBox(box: TextBox): boolean {
  return isImageBox(box) && /\.svg(?:[?#]|$)/i.test(box.src);
}

export function imageTintFilter(tint: ImageTint | undefined): string | undefined {
  if (tint === "white") return "brightness(0) invert(1)";
  if (tint === "black") return "brightness(0)";
  return undefined;
}

export type ClientMessage =
  | { type: "text"; slideId: string; boxId: string; text: string }
  | { type: "index"; index: number }
  | { type: "hold"; hold: boolean }
  | { type: "visibility"; slideId: string; hidden: boolean }
  | { type: "insertSlide"; afterId: string | null; slide: Slide }
  | { type: "deleteSlide"; slideId: string }
  | { type: "moveSlide"; slideId: string; toIndex: number }
  | { type: "addBox"; slideId: string; box: TextBox }
  | { type: "reorderBox"; slideId: string; boxId: string; toIndex: number }
  | { type: "deleteBox"; slideId: string; boxId: string }
  | { type: "updateBox"; slideId: string; boxId: string; patch: BoxPatch }
  | { type: "autoplay"; autoplay: boolean }
  | { type: "deckTiming"; seconds: number }
  | { type: "slideTiming"; slideId: string; seconds: number | null }
  | { type: "sponsor"; slideId: string; sponsor: boolean | null }
  | { type: "setDeck"; slides: Slide[] };

const MESSAGE_TYPES = new Set<ClientMessage["type"]>([
  "text",
  "index",
  "hold",
  "autoplay",
  "deckTiming",
  "slideTiming",
  "sponsor",
  "visibility",
  "insertSlide",
  "deleteSlide",
  "moveSlide",
  "addBox",
  "reorderBox",
  "deleteBox",
  "updateBox",
  "setDeck",
]);

export function isClientMessage(value: unknown): value is ClientMessage {
  if (!value || typeof value !== "object") return false;
  const message = value as { type?: string };
  return typeof message.type === "string" && MESSAGE_TYPES.has(message.type as ClientMessage["type"]);
}

export function visibleSlides(deck: Deck): Slide[] {
  return deck.slides.filter((slide) => !slide.hidden);
}

/** A slide is part of the sponsorship digest unless its override says otherwise. */
export function isSponsorSlide(slide: Slide): boolean {
  if (typeof slide.sponsor === "boolean") return slide.sponsor;
  return slide.boxes.some(
    (box) =>
      box.kind !== "image" &&
      box.kind !== "shape" &&
      typeof box.text === "string" &&
      /sponsor/i.test(box.text),
  );
}

export function clampIndex(deck: Deck, index: number): number {
  const count = visibleSlides(deck).length;
  if (count === 0) return 0;
  return Math.max(0, Math.min(index, count - 1));
}

export function slideLabel(slide: Slide, number: number): string {
  if (slide.kind === "attendance") return "Attendance";
  const line = slide.boxes
    .map((box) => (isImageBox(box) || box.kind === "shape" ? "" : box.text.trim()))
    .find(Boolean);
  return line?.split("\n")[0] ?? `Slide ${number}`;
}
