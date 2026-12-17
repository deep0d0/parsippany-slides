import {
  SLIDE_ASPECT,
  SLIDE_POINTS,
  shapeLabel,
  type ImageFit,
  type ShapeKind,
  type Slide,
  type TextBox,
} from "../shared/types";

export function newId(prefix: string): string {
  const bytes = crypto.getRandomValues(new Uint8Array(4));
  const suffix = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${prefix}-${suffix}`;
}

export function textBox(partial: Partial<TextBox> = {}): TextBox {
  return {
    id: newId("b"),
    name: "Text",
    x: 0.12,
    y: 0.38,
    w: 0.76,
    h: 0.16,
    text: "Text",
    fontFamily: "Visby CF Extra Bold",
    fontSize: 72 / SLIDE_POINTS,
    color: "#FFFFFF",
    align: "center",
    anchor: "center",
    italic: false,
    padTop: 0.002,
    padRight: 0.002,
    padBottom: 0.002,
    padLeft: 0.002,
    ...partial,
  };
}

export function nativeImageFrame(aspect: number): Pick<TextBox, "x" | "y" | "w" | "h"> {
  const ratio = Math.min(10, Math.max(0.1, aspect)) / SLIDE_ASPECT;
  if (ratio >= 1) {
    const h = 1 / ratio;
    return { x: 0, y: (1 - h) / 2, w: 1, h };
  }
  const w = ratio;
  return { x: (1 - w) / 2, y: 0, w, h: 1 };
}

export function imageBox(src: string, aspect: number, fit: ImageFit): TextBox {
  const frame = fit === "cover" ? { x: 0, y: 0, w: 1, h: 1 } : nativeImageFrame(aspect);
  return {
    id: newId("b"),
    name: "Image",
    ...frame,
    text: "",
    fontFamily: "Visby CF Extra Bold",
    fontSize: 72 / SLIDE_POINTS,
    color: "#FFFFFF",
    align: "center",
    anchor: "center",
    italic: false,
    padTop: 0,
    padRight: 0,
    padBottom: 0,
    padLeft: 0,
    kind: "image",
    src,
    fit,
    aspect,
    rotation: 0,
    flipX: false,
    flipY: false,
    opacity: 1,
    cropTop: 0,
    cropRight: 0,
    cropBottom: 0,
    cropLeft: 0,
  };
}

export function shapeBox(shape: ShapeKind, cornerRadius = 0): TextBox {
  const frame =
    shape === "ellipse"
      ? { w: 0.2, h: 0.2 * SLIDE_ASPECT }
      : shape === "triangle" || shape === "diamond"
        ? { w: 0.18, h: 0.37 }
        : shape === "arrow"
          ? { w: 0.28, h: 0.23 }
          : { w: 0.26, h: 0.26 };
  const radius = Math.min(0.5, Math.max(0, cornerRadius));
  return {
    id: newId("b"),
    name: shapeLabel(shape, radius),
    x: (1 - frame.w) / 2,
    y: (1 - frame.h) / 2,
    ...frame,
    text: "",
    fontFamily: "Visby CF Extra Bold",
    fontSize: 72 / SLIDE_POINTS,
    color: "#E4C27A",
    align: "center",
    anchor: "center",
    italic: false,
    padTop: 0,
    padRight: 0,
    padBottom: 0,
    padLeft: 0,
    kind: "shape",
    shape,
    opacity: 1,
    cornerRadius: radius,
  };
}

export function duplicateSlide(slide: Slide): Slide {
  return {
    ...structuredClone(slide),
    id: newId("s"),
    boxes: slide.boxes.map((box) => ({ ...structuredClone(box), id: newId("b") })),
  };
}
