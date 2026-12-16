/**
 * Slide templates and uploaded fonts. Both are archive assets, stored beside
 * decks/media and never applied to existing deck slides unless the user asks.
 */
import { randomBytes } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { sanitizeTemplateSlides } from "../src/shared/reduce";
import {
  FONT_FAMILIES,
  MAX_FONT_BYTES,
  MAX_MEDIA_BYTES,
  SLIDE_POINTS,
  isSafeFontFamily,
  type FontLibrary,
  type SlideTemplate,
  type TemplateLibrary,
  type TemplateSlide,
  type UploadedFont,
} from "../src/shared/types";

const MAX_STYLES = 60;
const MAX_COPY_SOURCES = 200;

const FONT_FORMATS: Record<
  string,
  { format: UploadedFont["format"]; mime: string }
> = {
  ttf: { format: "truetype", mime: "font/ttf" },
  otf: { format: "opentype", mime: "font/otf" },
  woff: { format: "woff", mime: "font/woff" },
  woff2: { format: "woff2", mime: "font/woff2" },
};

export class DesignError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

function safeSegment(value: string): string {
  if (!/^[\w-][\w.-]{0,79}$/.test(value) || value.includes("..")) {
    throw new DesignError("Not found", 404);
  }
  return value;
}

function cleanName(value: unknown, fallback: string, max = 80): string {
  if (typeof value !== "string") return fallback;
  const cleaned = value.replace(/\s+/g, " ").trim().slice(0, max);
  return cleaned || fallback;
}

function validSlidePoints(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 10000
    ? value
    : undefined;
}

function blankStyle(): TemplateSlide {
  return {
    id: `ts-${randomBytes(4).toString("hex")}`,
    name: "Blank",
    background: null,
    boxes: [],
  };
}

function validFontBytes(extension: string, bytes: Uint8Array): boolean {
  if (bytes.byteLength < 12) return false;
  const head = Buffer.from(bytes.subarray(0, 4)).toString("latin1");
  if (extension === "woff") return head === "wOFF";
  if (extension === "woff2") return head === "wOF2";
  if (extension === "otf" || extension === "ttf") {
    return (
      head === "OTTO" ||
      head === "true" ||
      head === "ttcf" ||
      (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0)
    );
  }
  return false;
}

async function writeAtomic(target: string, data: string | Uint8Array): Promise<void> {
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, data);
  await rename(temp, target);
}

function normalizeTemplate(value: unknown): SlideTemplate | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Partial<SlideTemplate>;
  if (typeof raw.id !== "string" || !/^[\w-]{1,40}$/.test(raw.id)) return null;
  const slides = sanitizeTemplateSlides(raw.slides).slice(0, MAX_STYLES);
  if (slides.length === 0) return null;
  const template: SlideTemplate = {
    id: raw.id,
    name: cleanName(raw.name, "Untitled template"),
    slides,
    updatedAt:
      typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt)
        ? raw.updatedAt
        : Date.now(),
  };
  const points = validSlidePoints(raw.slidePoints);
  if (points !== undefined) template.slidePoints = points;
  return template;
}

export class DesignStore {
  private readonly archiveDir: string;
  private readonly mediaDir: string;
  private readonly templatesFile: string;
  private readonly fontsDir: string;
  private readonly fontsFile: string;
  private templates: SlideTemplate[] = [];
  private defaultTemplateId: string | null = null;
  private fonts: UploadedFont[] = [];
  private writes: Promise<void> = Promise.resolve();

  constructor(options: { archiveDir: string; mediaDir: string }) {
    this.archiveDir = options.archiveDir;
    this.mediaDir = options.mediaDir;
    this.templatesFile = join(this.archiveDir, "templates.json");
    this.fontsDir = join(this.archiveDir, "fonts");
    this.fontsFile = join(this.archiveDir, "fonts.json");
  }

  async init(): Promise<void> {
    await mkdir(this.archiveDir, { recursive: true });
    await mkdir(this.mediaDir, { recursive: true });
    await mkdir(this.fontsDir, { recursive: true });
    await this.loadTemplates();
    await this.loadFonts();
  }

  async flush(): Promise<void> {
    await this.writes;
  }

  listTemplates(): TemplateLibrary {
    return structuredClone({
      defaultTemplateId: this.defaultTemplateId,
      templates: this.templates,
    });
  }

  async createTemplate(input: { name?: unknown; slidePoints?: unknown; slides?: unknown } | null): Promise<SlideTemplate> {
    if (this.templates.length >= MAX_STYLES) {
      throw new DesignError("You already have the maximum number of templates.", 400);
    }
    if (Array.isArray(input?.slides) && input.slides.length > MAX_STYLES) {
      throw new DesignError(`A template can have at most ${MAX_STYLES} slide styles.`, 400);
    }
    const id = `tpl-${randomBytes(6).toString("hex")}`;
    let slides = input?.slides !== undefined ? sanitizeTemplateSlides(input.slides) : [];
    if (slides.length === 0) slides = [blankStyle()];
    const template: SlideTemplate = {
      id,
      name: cleanName(input?.name, "Untitled template"),
      slides: slides.slice(0, MAX_STYLES),
      updatedAt: Date.now(),
    };
    const points = validSlidePoints(input?.slidePoints);
    if (points !== undefined) template.slidePoints = points;
    this.templates.push(template);
    await this.persistTemplates();
    return structuredClone(template);
  }

  async updateTemplate(
    id: string,
    body: { name?: unknown; slidePoints?: unknown; slides?: unknown } | null,
  ): Promise<SlideTemplate> {
    const template = this.findTemplate(safeSegment(id));
    if (body && "name" in body) template.name = cleanName(body.name, "Untitled template");
    if (body && body.slidePoints !== undefined) {
      const points = validSlidePoints(body.slidePoints);
      if (points !== undefined) template.slidePoints = points;
    }
    if (body && body.slides !== undefined) {
      if (Array.isArray(body.slides) && body.slides.length > MAX_STYLES) {
        throw new DesignError(`A template can have at most ${MAX_STYLES} slide styles.`, 400);
      }
      const slides = sanitizeTemplateSlides(body.slides);
      if (slides.length === 0) {
        throw new DesignError("A template needs at least one slide style.", 400);
      }
      template.slides = slides;
    }
    template.updatedAt = Date.now();
    await this.persistTemplates();
    return structuredClone(template);
  }

  async deleteTemplate(id: string): Promise<void> {
    const safeId = safeSegment(id);
    const index = this.templates.findIndex((template) => template.id === safeId);
    if (index === -1) throw new DesignError("Unknown template", 404);
    this.templates.splice(index, 1);
    if (this.defaultTemplateId === safeId) this.defaultTemplateId = null;
    await this.persistTemplates();
    await rm(join(this.mediaDir, safeId), { recursive: true, force: true });
  }

  async setDefaultTemplate(id: string | null): Promise<TemplateLibrary> {
    if (id === null) {
      this.defaultTemplateId = null;
    } else {
      this.findTemplate(safeSegment(id));
      this.defaultTemplateId = id;
    }
    await this.persistTemplates();
    return this.listTemplates();
  }

  async saveTemplateMedia(
    id: string,
    name: string,
    mime: string,
    bytes: Uint8Array,
  ): Promise<void> {
    this.findTemplate(safeSegment(id));
    const safeName = safeSegment(name);
    if (bytes.byteLength < 8 || bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new DesignError(
        `That image is too large to save. The limit is ${MAX_MEDIA_BYTES / 1_000_000} MB.`,
        413,
      );
    }
    if (!mime.startsWith("image/")) throw new DesignError("Only images can be stored.", 415);
    const directory = join(this.mediaDir, id);
    await mkdir(directory, { recursive: true });
    await writeAtomic(join(directory, safeName), bytes);
  }

  /**
   * Copy deck, template, or shared images into one deck or template folder and
   * return a map from old link to the new self-contained link.
   */
  async copyMedia(
    targetType: "file" | "template",
    targetId: string,
    srcs: unknown,
  ): Promise<Record<string, string>> {
    if (!Array.isArray(srcs) || srcs.some((item) => typeof item !== "string")) {
      throw new DesignError("Send a list of image links.", 400);
    }
    const target = safeSegment(targetId);
    if (targetType === "template") {
      this.findTemplate(target);
    } else {
      const deck = await stat(join(this.archiveDir, "decks", `${target}.json`)).catch(() => null);
      if (!deck?.isFile()) throw new DesignError("Unknown file", 404);
    }
    const targetDir = join(this.mediaDir, target);
    await mkdir(targetDir, { recursive: true });
    const map: Record<string, string> = {};
    const taken = new Set<string>();
    let loadedTaken = false;

    for (const raw of [...new Set(srcs as string[])].slice(0, MAX_COPY_SOURCES)) {
      const src = raw.trim();
      if (!src) continue;
      const api = src.match(/^\/api\/media\/([\w-]{1,40})\/([\w.-]{1,80})$/);
      const shared = src.match(/^\/media\/([\w.-]{1,80})$/);
      let sourceId: string;
      let name: string;
      if (api) {
        sourceId = safeSegment(api[1]);
        name = safeSegment(api[2]);
      } else if (shared) {
        sourceId = "_shared";
        name = safeSegment(shared[1]);
      } else {
        throw new DesignError("One of the images has an unknown link.", 400);
      }
      if (sourceId === target) {
        map[src] = src;
        continue;
      }
      if (!loadedTaken) {
        const existing = await readdir(targetDir).catch(() => [] as string[]);
        for (const entry of existing) taken.add(entry);
        loadedTaken = true;
      }
      const data = await readFile(join(this.mediaDir, sourceId, name)).catch(() => null);
      if (!data) throw new DesignError("One of the images in that design is missing.", 400);
      if (data.byteLength > MAX_MEDIA_BYTES) {
        throw new DesignError("One of the images is larger than the image limit.", 413);
      }
      let targetName = name;
      if (taken.has(targetName)) {
        const dot = targetName.lastIndexOf(".");
        const stem = dot > 0 ? targetName.slice(0, dot) : targetName;
        const end = dot > 0 ? targetName.slice(dot) : "";
        let counter = 2;
        while (taken.has(`${stem}-${counter}${end}`)) counter += 1;
        targetName = `${stem}-${counter}${end}`;
      }
      taken.add(targetName);
      await writeAtomic(join(targetDir, targetName), data);
      map[src] = `/api/media/${target}/${targetName}`;
    }
    return map;
  }

  listFonts(): FontLibrary {
    return {
      builtIn: [...FONT_FAMILIES],
      uploaded: structuredClone(this.fonts),
    };
  }

  async addFont(input: {
    family: unknown;
    style?: unknown;
    filename?: unknown;
    bytes: Uint8Array;
  }): Promise<UploadedFont> {
    if (!isSafeFontFamily(input.family)) {
      throw new DesignError(
        "Enter a font family name with letters, numbers, spaces, or simple punctuation.",
        400,
      );
    }
    const family = input.family.trim();
    const rawStyle = input.style === undefined ? "normal" : input.style;
    if (rawStyle !== "normal" && rawStyle !== "italic") {
      throw new DesignError("Choose a normal or italic font style.", 400);
    }
    const style: UploadedFont["style"] = rawStyle;
    const filename = typeof input.filename === "string" ? input.filename : "";
    const extension = extname(filename).slice(1).toLowerCase();
    const format = FONT_FORMATS[extension];
    if (!format) {
      throw new DesignError("Choose a .ttf, .otf, .woff, or .woff2 font file.", 400);
    }
    const bytes = input.bytes;
    if (bytes.byteLength > MAX_FONT_BYTES) {
      throw new DesignError(
        `That font file is too large. The limit is ${MAX_FONT_BYTES / 1_000_000} MB.`,
        413,
      );
    }
    if (!validFontBytes(extension, bytes)) {
      throw new DesignError(`That file is not a valid .${extension} font.`, 400);
    }
    if (
      this.fonts.some(
        (font) => font.family.toLowerCase() === family.toLowerCase() && font.style === style,
      )
    ) {
      throw new DesignError(
        `A ${style} font named "${family}" already exists. Delete it before uploading a replacement.`,
        409,
      );
    }
    const id = `font-${randomBytes(6).toString("hex")}`;
    const file = `${id}.${extension}`;
    await mkdir(this.fontsDir, { recursive: true });
    await writeAtomic(join(this.fontsDir, file), bytes);
    const record: UploadedFont = {
      id,
      family,
      file,
      format: format.format,
      style,
      size: bytes.byteLength,
      uploadedAt: Date.now(),
    };
    this.fonts.push(record);
    await this.persistFonts();
    return structuredClone(record);
  }

  async deleteFont(id: string): Promise<void> {
    const safeId = safeSegment(id);
    const index = this.fonts.findIndex((font) => font.id === safeId);
    if (index === -1) throw new DesignError("Unknown font", 404);
    const [removed] = this.fonts.splice(index, 1);
    await this.persistFonts();
    await rm(join(this.fontsDir, removed.file), { force: true });
  }

  async readFont(name: string): Promise<{ mime: string; bytes: Buffer } | null> {
    const safeName = safeSegment(name);
    if (!this.fonts.some((font) => font.file === safeName)) return null;
    const extension = extname(safeName).slice(1).toLowerCase();
    const format = FONT_FORMATS[extension];
    if (!format) return null;
    try {
      return { mime: format.mime, bytes: await readFile(join(this.fontsDir, safeName)) };
    } catch {
      return null;
    }
  }

  fontCss(): string {
    const lines = ["/* Uploaded fonts. */"];
    for (const font of this.fonts) {
      lines.push(
        [
          "@font-face {",
          `  font-family: "${font.family}";`,
          `  src: url("/api/fonts/file/${font.file}") format("${font.format}");`,
          `  font-style: ${font.style === "italic" ? "oblique" : "normal"};`,
          "  font-weight: 400;",
          "  font-display: swap;",
          "}",
        ].join("\n"),
      );
    }
    return `${lines.join("\n")}\n`;
  }

  private findTemplate(id: string): SlideTemplate {
    const template = this.templates.find((item) => item.id === id);
    if (!template) throw new DesignError("Unknown template", 404);
    return template;
  }

  private async loadTemplates(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.templatesFile, "utf8")) as {
        defaultTemplateId?: unknown;
        templates?: unknown;
      };
      const seen = new Set<string>();
      if (Array.isArray(raw?.templates)) {
        for (const item of raw.templates) {
          const template = normalizeTemplate(item);
          if (!template || seen.has(template.id)) continue;
          seen.add(template.id);
          this.templates.push(template);
        }
      }
      if (
        typeof raw?.defaultTemplateId === "string" &&
        this.templates.some((template) => template.id === raw.defaultTemplateId)
      ) {
        this.defaultTemplateId = raw.defaultTemplateId;
      }
    } catch {
      // No template library yet.
    }
  }

  private async loadFonts(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.fontsFile, "utf8")) as { fonts?: unknown };
      if (!Array.isArray(raw?.fonts)) return;
      for (const item of raw.fonts) {
        if (!item || typeof item !== "object") continue;
        const font = item as Partial<UploadedFont>;
        if (
          typeof font.id !== "string" ||
          !/^font-[\w-]{1,36}$/.test(font.id) ||
          !isSafeFontFamily(font.family) ||
          typeof font.file !== "string" ||
          !/^[\w-][\w.-]{0,79}$/.test(font.file) ||
          font.file.includes("..") ||
          (font.style !== "normal" && font.style !== "italic") ||
          (font.format !== "truetype" &&
            font.format !== "opentype" &&
            font.format !== "woff" &&
            font.format !== "woff2")
        ) {
          continue;
        }
        const info = await stat(join(this.fontsDir, font.file)).catch(() => null);
        if (!info?.isFile()) continue;
        this.fonts.push({
          id: font.id,
          family: font.family.trim(),
          file: font.file,
          format: font.format,
          style: font.style,
          size: info.size,
          uploadedAt: typeof font.uploadedAt === "number" ? font.uploadedAt : Date.now(),
        });
      }
    } catch {
      // No uploaded fonts yet.
    }
  }

  private persistTemplates(): Promise<void> {
    return this.queue(() =>
      writeAtomic(
        this.templatesFile,
        JSON.stringify({ defaultTemplateId: this.defaultTemplateId, templates: this.templates }),
      ),
    );
  }

  private persistFonts(): Promise<void> {
    return this.queue(() =>
      writeAtomic(this.fontsFile, JSON.stringify({ fonts: this.fonts })),
    );
  }

  private queue(task: () => Promise<void>): Promise<void> {
    const run = this.writes.then(task, task);
    this.writes = run.catch((error: Error) => {
      console.error(`slides: could not save design data: ${error.message}`);
    });
    return run;
  }
}
