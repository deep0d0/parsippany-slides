import JSZip from "jszip";
import {
  SLIDE_ASPECT,
  SLIDE_BACKGROUND,
  clampLineStroke,
  fontStyleKeyword,
  isImageBox,
  isShapeBox,
  type ImageTint,
  type Slide,
  type TextBox,
} from "../shared/types";
import { imagePlacement } from "./media";

/** Images are made at 1920 × 1080 so text and photos stay sharp on a TV or in a printout. */
const WIDTH = 1920;
const HEIGHT = Math.round(WIDTH / SLIDE_ASPECT);
const LINE_HEIGHT = 1.02;

export type DownloadResult = { missing: number };

/** Save each slide as a PNG in one ZIP file. */
export async function downloadSlides(
  slides: Slide[],
  title: string,
  onProgress?: (done: number, total: number) => void,
): Promise<DownloadResult> {
  if (!slides.length) throw new Error("This deck has no slides to download.");
  const base = slug(title);
  const zip = new JSZip();
  let missing = 0;
  for (let index = 0; index < slides.length; index += 1) {
    onProgress?.(index, slides.length);
    const rendered = await renderSlide(slides[index]);
    missing += rendered.missing;
    const number = String(index + 1).padStart(2, "0");
    zip.file(`${base}-${number}.png`, rendered.blob);
    // Let the browser paint the progress note before the next slide.
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  onProgress?.(slides.length, slides.length);
  const archive = await zip.generateAsync({ type: "blob", compression: "STORE" });
  const url = URL.createObjectURL(archive);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${base}-slides.zip`;
  link.rel = "noopener";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { missing };
}

/** Draw one slide into a PNG, using the same layout rules as the lobby screen. */
export async function renderSlide(slide: Slide): Promise<{ blob: Blob; missing: number }> {
  await loadFonts([slide]);
  const [canvas, ctx] = makeCanvas(WIDTH, HEIGHT);
  ctx.fillStyle = slide.backgroundColor ?? SLIDE_BACKGROUND;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  let missing = 0;
  if (slide.background) {
    const image = await loadImage(slide.background);
    if (!image || !drawBackground(ctx, image, slide.backgroundTint)) missing += 1;
  }
  for (const box of slide.boxes) {
    if (isImageBox(box)) {
      if (!(await drawImage(ctx, box))) missing += 1;
    } else if (isShapeBox(box)) {
      drawShape(ctx, box);
    } else {
      drawText(ctx, box);
    }
  }
  return new Promise<{ blob: Blob; missing: number }>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve({ blob, missing });
      else reject(new Error("This browser could not make a PNG image."));
    }, "image/png");
  });
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw slide images.");
  return [canvas, ctx];
}

async function loadFonts(slides: Slide[]): Promise<void> {
  await document.fonts.ready;
  const seen = new Set<string>();
  const jobs: Promise<unknown>[] = [];
  for (const slide of slides) {
    for (const box of slide.boxes) {
      if (isImageBox(box) || isShapeBox(box)) continue;
      const style = fontStyleKeyword(box.italic);
      const weight = box.fontWeight ?? 400;
      const key = `${style}:${weight}:${box.fontFamily}`;
      if (seen.has(key)) continue;
      seen.add(key);
      jobs.push(document.fonts.load(`${style} ${weight} 64px "${box.fontFamily}"`).catch(() => undefined));
    }
  }
  await Promise.all(jobs);
}

const imageCache = new Map<string, Promise<HTMLImageElement | null>>();

function loadImage(src: string): Promise<HTMLImageElement | null> {
  const cached = imageCache.get(src);
  if (cached) return cached;
  const pending = new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
  imageCache.set(src, pending);
  return pending;
}

/** Same object-fit: cover crop the lobby uses for the full-slide artwork. */
function drawBackground(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  tint: ImageTint | undefined,
): boolean {
  if (image.naturalWidth < 1 || image.naturalHeight < 1) return false;
  const scale = Math.max(WIDTH / image.naturalWidth, HEIGHT / image.naturalHeight);
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const left = (WIDTH - width) / 2;
  const top = (HEIGHT - height) / 2;
  if (!tint) {
    ctx.drawImage(image, left, top, width, height);
    return true;
  }
  const [layer, layerCtx] = makeCanvas(WIDTH, HEIGHT);
  layerCtx.drawImage(image, left, top, width, height);
  layerCtx.globalCompositeOperation = "source-in";
  layerCtx.fillStyle = tint === "white" ? "#ffffff" : "#000000";
  layerCtx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.drawImage(layer, 0, 0);
  return true;
}

/** Draw an image box with its crop, fit, tint, opacity, flip, and rotation. */
async function drawImage(ctx: CanvasRenderingContext2D, box: TextBox): Promise<boolean> {
  if (!isImageBox(box)) return true;
  const image = await loadImage(box.src);
  if (!image || image.naturalWidth < 1 || image.naturalHeight < 1) return false;
  const frameW = box.w * WIDTH;
  const frameH = box.h * HEIGHT;
  const placement = imagePlacement(box, frameW, frameH);
  if (!placement) return false;

  const [layer, layerCtx] = makeCanvas(frameW, frameH);
  layerCtx.drawImage(image, placement.offsetX, placement.offsetY, placement.imageW, placement.imageH);
  if (box.tint) {
    layerCtx.globalCompositeOperation = "source-in";
    layerCtx.fillStyle = box.tint === "white" ? "#ffffff" : "#000000";
    layerCtx.fillRect(0, 0, layer.width, layer.height);
  }

  ctx.save();
  ctx.globalAlpha = box.opacity ?? 1;
  ctx.translate(box.x * WIDTH + frameW / 2, box.y * HEIGHT + frameH / 2);
  ctx.rotate(((box.rotation ?? 0) * Math.PI) / 180);
  ctx.scale(box.flipX ? -1 : 1, box.flipY ? -1 : 1);
  ctx.drawImage(layer, -frameW / 2, -frameH / 2, frameW, frameH);
  ctx.restore();
  return true;
}

/** Draw a vector shape with its fill, corner radius, and opacity. */
function drawShape(ctx: CanvasRenderingContext2D, box: TextBox): void {
  if (!isShapeBox(box)) return;
  const x = box.x * WIDTH;
  const y = box.y * HEIGHT;
  const w = box.w * WIDTH;
  const h = box.h * HEIGHT;
  if (!(w > 0 && h > 0)) return;
  const shape = box.shape;
  ctx.save();
  ctx.globalAlpha = box.opacity ?? 1;
  if (shape === "line") {
    ctx.strokeStyle = box.color;
    ctx.lineWidth = clampLineStroke(box.strokeWidth) * HEIGHT;
    ctx.lineCap = "butt";
    ctx.beginPath();
    ctx.moveTo(x, y + h / 2);
    ctx.lineTo(x + w, y + h / 2);
    ctx.stroke();
    ctx.restore();
    return;
  }
  ctx.fillStyle = box.color;
  ctx.beginPath();
  if (shape === "ellipse") {
    ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
  } else if (shape === "triangle") {
    ctx.moveTo(x + w / 2, y);
    ctx.lineTo(x + w, y + h);
    ctx.lineTo(x, y + h);
    ctx.closePath();
  } else if (shape === "diamond") {
    ctx.moveTo(x + w / 2, y);
    ctx.lineTo(x + w, y + h / 2);
    ctx.lineTo(x + w / 2, y + h);
    ctx.lineTo(x, y + h / 2);
    ctx.closePath();
  } else if (shape === "arrow") {
    ctx.moveTo(x, y + h * 0.3);
    ctx.lineTo(x + w * 0.6, y + h * 0.3);
    ctx.lineTo(x + w * 0.6, y + h * 0.05);
    ctx.lineTo(x + w, y + h * 0.5);
    ctx.lineTo(x + w * 0.6, y + h * 0.95);
    ctx.lineTo(x + w * 0.6, y + h * 0.7);
    ctx.lineTo(x, y + h * 0.7);
    ctx.closePath();
  } else {
    const r = Math.min(0.5, Math.max(0, box.cornerRadius ?? 0)) * Math.min(w, h);
    if (r > 0) {
      ctx.moveTo(x + r, y);
      ctx.lineTo(x + w - r, y);
      ctx.quadraticCurveTo(x + w, y, x + w, y + r);
      ctx.lineTo(x + w, y + h - r);
      ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
      ctx.lineTo(x + r, y + h);
      ctx.quadraticCurveTo(x, y + h, x, y + h - r);
      ctx.lineTo(x, y + r);
      ctx.quadraticCurveTo(x, y, x + r, y);
      ctx.closePath();
    } else {
      ctx.rect(x, y, w, h);
    }
  }
  ctx.fill();
  ctx.restore();
}

/** Wrap text at spaces, the same way white-space: pre-wrap and word-break: normal do. */
function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(" ");
    let line = words[0] ?? "";
    for (let index = 1; index < words.length; index += 1) {
      const candidate = `${line} ${words[index]}`;
      if (line && ctx.measureText(candidate).width > maxWidth) {
        lines.push(line);
        line = words[index];
      } else {
        line = candidate;
      }
    }
    lines.push(line);
  }
  return lines;
}

/** Draw a text box with its padding, alignment, vertical anchor, and 1.02 line height. */
function drawText(ctx: CanvasRenderingContext2D, box: TextBox): void {
  const text = box.text.replace(/\n$/, "");
  if (!text.trim()) return;
  const fontPx = box.fontSize * HEIGHT;
  if (!(fontPx > 0)) return;
  const frameX = box.x * WIDTH;
  const frameY = box.y * HEIGHT;
  const frameW = box.w * WIDTH;
  const frameH = box.h * HEIGHT;
  const padTop = box.padTop * HEIGHT;
  const padRight = box.padRight * WIDTH;
  const padBottom = box.padBottom * HEIGHT;
  const padLeft = box.padLeft * WIDTH;
  const contentW = Math.max(1, frameW - padLeft - padRight);
  const contentH = Math.max(0, frameH - padTop - padBottom);

  ctx.save();
  ctx.font = `${fontStyleKeyword(box.italic)} ${box.fontWeight ?? 400} ${fontPx}px "${box.fontFamily}", Arial, sans-serif`;
  ctx.fillStyle = box.color;
  ctx.textAlign = box.align === "left" ? "left" : box.align === "right" ? "right" : "center";
  ctx.textBaseline = "alphabetic";

  const lines = wrapText(ctx, text, contentW);
  const advance = fontPx * LINE_HEIGHT;
  const metrics = ctx.measureText("Mg");
  const ascent = metrics.fontBoundingBoxAscent ?? fontPx * 0.8;
  const descent = metrics.fontBoundingBoxDescent ?? fontPx * 0.2;
  const leading = (advance - (ascent + descent)) / 2;
  let top = frameY + padTop;
  if (box.anchor === "center") top += (contentH - lines.length * advance) / 2;
  else if (box.anchor === "end") top += contentH - lines.length * advance;
  const x =
    box.align === "left"
      ? frameX + padLeft
      : box.align === "right"
        ? frameX + frameW - padRight
        : frameX + padLeft + contentW / 2;
  for (let index = 0; index < lines.length; index += 1) {
    const baseline = top + index * advance + leading + ascent;
    ctx.fillText(lines[index], x, baseline);
  }
  ctx.restore();
}

function slug(title: string): string {
  const clean = title
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[-\s]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return clean || "slides";
}
