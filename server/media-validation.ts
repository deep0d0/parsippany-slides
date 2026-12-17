import { extname } from "node:path";

/** CSP for uploaded media. Blocks script execution if an SVG is opened directly. */
export const MEDIA_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'";

const MIME_BY_EXTENSION: Record<string, string[]> = {
  png: ["image/png"],
  jpg: ["image/jpeg", "image/jpg"],
  jpeg: ["image/jpeg", "image/jpg"],
  gif: ["image/gif"],
  webp: ["image/webp"],
  svg: ["image/svg+xml"],
};

const SVG_OPEN =
  /^\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg(?:\s+(?:PUBLIC|SYSTEM)\s+(?:"[^"]*"|'[^']*')(?:\s+(?:"[^"]*"|'[^']*'))?)?\s*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i;
const ACTIVE_TAG =
  /<(?:[a-z][\w.-]*:)?script\b|<(?:[a-z][\w.-]*:)?foreignObject\b|\son[a-z]{3,}\s*=\s*["']|\son(?:load|click|error|mouseover|mouseout|focus|blur|begin|end|activate|unload|toggle|input|change)\s*=|javascript\s*:/i;
const ACTIVE_ANIMATION =
  /<(?:[a-z][\w.-]*:)?(?:set|animate)\b[^>]*\battributeName\s*=\s*["']?\s*on[a-z]+/i;

function startsWith(bytes: Uint8Array, signature: number[] | string, offset = 0): boolean {
  if (bytes.byteLength < offset + signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    const expected = typeof signature === "string" ? signature.charCodeAt(index) : signature[index];
    if (bytes[offset + index] !== expected) return false;
  }
  return true;
}

/** Return a user-facing problem when an upload is not a valid, safe image of its named type. */
export function imageUploadProblem(name: string, mime: string, bytes: Uint8Array): string | null {
  const extension = extname(name).slice(1).toLowerCase();
  const allowedMimes = MIME_BY_EXTENSION[extension];
  if (!allowedMimes) return "Choose a PNG, JPEG, GIF, WebP, or SVG image.";
  const declared = mime.split(";", 1)[0].trim().toLowerCase();
  if (!allowedMimes.includes(declared)) {
    return `That file type does not match the .${extension} file name.`;
  }
  if (bytes.byteLength < 8) return "That image file is empty or too small.";
  if (extension === "png") {
    return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
      ? null
      : "That file is not a valid PNG image.";
  }
  if (extension === "jpg" || extension === "jpeg") {
    return startsWith(bytes, [0xff, 0xd8, 0xff]) ? null : "That file is not a valid JPEG image.";
  }
  if (extension === "gif") {
    return startsWith(bytes, "GIF87a") || startsWith(bytes, "GIF89a")
      ? null
      : "That file is not a valid GIF image.";
  }
  if (extension === "webp") {
    return startsWith(bytes, "RIFF") && startsWith(bytes, "WEBP", 8)
      ? null
      : "That file is not a valid WebP image.";
  }
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes).replace(/^\uFEFF/, "");
  if (!SVG_OPEN.test(text)) {
    return "That file is not a valid SVG image.";
  }
  const withoutComments = text.replace(/<!--[\s\S]*?-->/g, "");
  if (/<!ENTITY\b/i.test(withoutComments)) {
    return "SVG files with scripts or embedded content are not allowed.";
  }
  const tags = withoutComments.match(/<[^>]*>/g) ?? [];
  if (tags.some((tag) => ACTIVE_TAG.test(tag) || ACTIVE_ANIMATION.test(tag))) {
    return "SVG files with scripts or embedded content are not allowed.";
  }
  return null;
}
