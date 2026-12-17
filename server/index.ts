/**
 * The app server.
 *
 * Serves the built client from ./dist, answers the /api/* routes, and runs the
 * live room over a WebSocket. State lives in DATA_DIR:
 *
 *   state.json             the room the main lobby screen is watching
 *   state-alt.json         the second screen's own slide, Hold, and Auto
 *   decks/<fileId>.json    every saved deck
 *   media/<fileId>/<name>  uploaded slide art
 */
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer, WebSocket } from "ws";
import seedJson from "../src/data/deck.json";
import { ensureAttendanceSlide } from "../src/shared/attendance";
import { reduce, sanitizeSeconds, sanitizeSlides, sanitizeTitle } from "../src/shared/reduce";
import { ApprovalError, ApprovalService, isHelpVideoFile } from "./approvals";
import { DesignError, DesignStore } from "./designs";
import { hostAllowed, parseAllowedHosts, requestHostAllowed } from "./host-guard";
import { imageUploadProblem, MEDIA_CSP } from "./media-validation";
import { TelegramError, TelegramService } from "./telegram";
import {
  parseAllowedUserIds,
  parseMaxPendingPerUser,
  type SubmissionPolicy,
} from "./telegram-access";
import {
  DEFAULT_ADVANCE_SECONDS,
  MAX_FONT_BYTES,
  MAX_MEDIA_BYTES,
  clampIndex,
  isClientMessage,
  visibleSlides,
  type ClientMessage,
  type Deck,
  type RoomState,
  type SavedFile,
  type Slide,
} from "../src/shared/types";

const seed = seedJson as Deck;
const MAX_FILES = 20;
const MAX_BODY_BYTES = 8_000_000;

function envPort(): number {
  const value = Number(process.env.PORT);
  return Number.isInteger(value) && value > 0 && value < 65536 ? value : 8080;
}

const PORT = envPort();
const HOST = process.env.HOST || "0.0.0.0";

/** Names this server answers to. Blocks DNS-rebinding pages. Unset leaves the check off. */
const ALLOWED_HOSTS = parseAllowedHosts(process.env.ALLOWED_HOSTS);

const allowedUsers = parseAllowedUserIds(process.env.TELEGRAM_ALLOWED_USER_IDS);
/** Who may send slides through the bot. Unset leaves the bot open to anyone who finds it. */
const SUBMISSION_POLICY: SubmissionPolicy = {
  allowedUserIds: allowedUsers.ids,
  maxPendingPerUser: parseMaxPendingPerUser(process.env.TELEGRAM_MAX_PENDING_PER_USER),
};

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const DIST_DIR = resolve(process.env.DIST_DIR ?? join(projectRoot, "dist"));
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(projectRoot, "data"));
const SLIDES_ARCHIVE_DIR = resolve(process.env.SLIDES_ARCHIVE_DIR ?? DATA_DIR);
const DECKS_DIR = join(SLIDES_ARCHIVE_DIR, "decks");
const MEDIA_DIR = join(SLIDES_ARCHIVE_DIR, "media");
const STATE_FILE = join(DATA_DIR, "state.json");
const LIBRARY_FILE = join(SLIDES_ARCHIVE_DIR, "library.json");
const TELEGRAM_FILE = join(DATA_DIR, "telegram.json");
const APPROVALS_FILE = join(DATA_DIR, "approvals.json");
const ALT_STATE_FILE = join(DATA_DIR, "state-alt.json");
const ARCHIVE_MIGRATION_FILE = join(DATA_DIR, "archive-migrated.json");
const designs = new DesignStore({ archiveDir: SLIDES_ARCHIVE_DIR, mediaDir: MEDIA_DIR });

const STATIC_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".map": "application/json; charset=utf-8",
};

const MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

class HttpError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type FileEntry = {
  id: string;
  title: string;
  updated: number;
  slides: number;
};

/** Screen 1 is the main lobby room. Screen 2 shows the same deck on its own schedule. */
type Screen = "main" | "alt";

type ScreenTimer = {
  timer: ReturnType<typeof setTimeout> | null;
  key: string;
};

/** Messages that move one screen and must not move the other. */
function movesScreen(message: ClientMessage): boolean {
  return message.type === "index" || message.type === "hold" || message.type === "autoplay";
}

/** A fresh screen state that shares a deck but starts its own show. */
function screenState(source: RoomState, index = 0): RoomState {
  return {
    fileId: source.fileId,
    deck: structuredClone(source.deck),
    index: clampIndex(source.deck, index),
    hold: false,
    autoplay: false,
    heldDeck: null,
    heldIndex: 0,
    rev: source.rev,
  };
}

type OpenBody = {
  title?: string;
  slides?: unknown;
  slidePoints?: number;
  advanceSeconds?: number;
};

function initialState(fileId: string): RoomState {
  return {
    fileId,
    deck: { ...seed, id: fileId, slides: ensureAttendanceSlide(seed.slides) },
    index: 0,
    hold: false,
    autoplay: false,
    heldDeck: null,
    heldIndex: 0,
    rev: 1,
  };
}

async function writeAtomic(target: string, data: string | Uint8Array): Promise<void> {
  const temp = `${target}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(temp, data);
  await rename(temp, target);
}

function mediaType(name: string): string {
  const extension = extname(name).slice(1).toLowerCase();
  return MEDIA_TYPES[extension] ?? "application/octet-stream";
}

function safeSegment(value: string): string {
  if (!/^[\w-][\w.-]{0,79}$/.test(value) || value.includes("..")) {
    throw new HttpError("Not found", 404);
  }
  return value;
}

class Room {
  private state: RoomState | null = null;
  private readonly files = new Map<string, FileEntry>();
  private readonly archived = new Set<string>();
  readonly telegram = new TelegramService(TELEGRAM_FILE, () => this.state?.deck ?? null);
  readonly approvals = new ApprovalService(APPROVALS_FILE, this.telegram, {
    saveSharedMedia: (bytes, extension) => this.saveSharedMedia(bytes, extension),
    addSubmissionSlide: (src) => this.addSubmissionSlide(src),
    loadHelpVideo: (filename) => this.loadHelpVideo(filename),
    deleteSharedMedia: (src) => this.deleteSharedMedia(src),
  }, SUBMISSION_POLICY);
  private readonly sockets = new Set<WebSocket>();
  private readonly altSockets = new Set<WebSocket>();
  private readonly living = new Set<WebSocket>();
  private alt: RoomState | null = null;
  private writes: Promise<void> = Promise.resolve();
  private readonly timers: Record<Screen, ScreenTimer> = {
    main: { timer: null, key: "off" },
    alt: { timer: null, key: "off" },
  };

  get now(): RoomState {
    if (!this.state) throw new Error("The room has not been loaded yet.");
    return this.state;
  }

  async init(): Promise<void> {
    await mkdir(DATA_DIR, { recursive: true });
    await mkdir(SLIDES_ARCHIVE_DIR, { recursive: true });
    await mkdir(DECKS_DIR, { recursive: true });
    await mkdir(MEDIA_DIR, { recursive: true });
    await designs.init();
    if (SLIDES_ARCHIVE_DIR !== DATA_DIR) await this.migrateLegacyArchive();
    await this.loadLibrary();
    await this.scan();
    const state = await this.loadState();
    this.state = state;
    if (this.archived.has(state.fileId)) {
      this.archived.delete(state.fileId);
      await this.persistLibrary();
    }
    if (!this.files.has(state.fileId)) {
      await writeAtomic(join(DECKS_DIR, `${state.fileId}.json`), JSON.stringify(state.deck));
      this.files.set(state.fileId, {
        id: state.fileId,
        title: sanitizeTitle(state.deck.title),
        updated: Date.now(),
        slides: state.deck.slides.length,
      });
    }
    await this.queue(() => writeAtomic(STATE_FILE, JSON.stringify(state)));
    this.alt = await this.loadAltState(state);
    await this.queue(() => writeAtomic(ALT_STATE_FILE, JSON.stringify(this.alt)));
    this.scheduleAutoplay("main");
    this.scheduleAutoplay("alt");
    await this.telegram.load();
    await this.approvals.load();
    this.telegram.setCallbackHandler((query) => this.approvals.handleCallback(query));
    this.telegram.setInbox((message) => this.approvals.ingest(message));
  }

  stop(): void {
    for (const screen of ["main", "alt"] as const) {
      const slot = this.timers[screen];
      if (slot.timer) clearTimeout(slot.timer);
      slot.timer = null;
      slot.key = "off";
    }
    this.telegram.stop();
    this.approvals.stop();
  }

  getState(screen: Screen = "main"): RoomState {
    return screen === "alt" ? this.altState : this.now;
  }

  private get altState(): RoomState {
    if (!this.alt) this.alt = screenState(this.now);
    return this.alt;
  }

  listFiles(): SavedFile[] {
    return [...this.files.values()]
      .filter((file) => file.slides > 0)
      .sort((a, b) => b.updated - a.updated)
      .map(({ id, title, updated, slides }) => ({
        id,
        title,
        updated,
        slides,
        archived: this.archived.has(id),
      }));
  }

  async archiveFile(id: string, archived: boolean): Promise<void> {
    if (!this.files.has(id)) throw new HttpError("Unknown file", 404);
    if (archived && id === this.now.fileId) {
      throw new HttpError("Open another deck before archiving the live one.", 400);
    }
    if (archived) this.archived.add(id);
    else this.archived.delete(id);
    await this.persistLibrary();
  }

  async deleteFile(id: string): Promise<void> {
    if (!this.files.has(id)) throw new HttpError("Unknown file", 404);
    if (id === this.now.fileId) {
      throw new HttpError("Open another deck before deleting the live one.", 400);
    }
    this.files.delete(id);
    this.archived.delete(id);
    await rm(join(DECKS_DIR, `${id}.json`), { force: true });
    await rm(join(MEDIA_DIR, id), { recursive: true, force: true });
    await this.persistLibrary();
  }

  async createFile(title: string): Promise<{ id: string; title: string }> {
    if (this.files.size >= MAX_FILES) {
      throw new HttpError("You already have the maximum number of saved files.", 400);
    }
    const id = `f-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const empty: Deck = { id, title, seedRevision: seed.seedRevision, slides: [] };
    await writeAtomic(join(DECKS_DIR, `${id}.json`), JSON.stringify(empty));
    this.files.set(id, { id, title, updated: Date.now(), slides: 0 });
    return { id, title };
  }

  async openFile(id: string, body: OpenBody | null): Promise<{ id: string; title: string }> {
    const entry = this.files.get(id);
    if (!entry) throw new HttpError("Unknown file", 404);
    if (this.archived.has(id)) {
      throw new HttpError("This deck is archived. Restore it before opening it.", 400);
    }
    const stored =
      id === this.now.fileId
        ? this.now.deck
        : (JSON.parse(await readFile(join(DECKS_DIR, `${id}.json`), "utf8")) as Deck);
    const slides = body?.slides ? sanitizeSlides(body.slides) : sanitizeSlides(stored.slides);
    if (slides.length === 0) throw new HttpError("This file has no slides yet.", 400);
    const title = sanitizeTitle(body?.title ?? stored.title ?? entry.title);
    const slidePoints =
      typeof body?.slidePoints === "number" && Number.isFinite(body.slidePoints)
        ? body.slidePoints
        : stored.slidePoints;
    const deck: Deck = { id, title, seedRevision: seed.seedRevision, slidePoints, slides };
    const advanceSeconds = sanitizeSeconds(body?.advanceSeconds ?? stored.advanceSeconds);
    if (advanceSeconds !== null) deck.advanceSeconds = advanceSeconds;
    const next: RoomState = {
      fileId: id,
      deck,
      index: 0,
      hold: false,
      autoplay: false,
      heldDeck: null,
      heldIndex: 0,
      rev: this.now.rev + 1,
    };
    const alt = screenState(next);
    // Screen 2 has its own revision count. Keep it rising so open tabs accept the new deck.
    alt.rev = Math.max(alt.rev, this.altState.rev + 1);
    await this.save(next);
    await this.saveAlt(alt);
    this.broadcast(next);
    this.broadcastAlt(alt);
    this.scheduleAutoplay("main");
    this.scheduleAutoplay("alt");
    return { id, title };
  }

  async saveMedia(fileId: string, name: string, mime: string, bytes: Uint8Array): Promise<void> {
    if (!this.files.has(fileId)) throw new HttpError("Unknown file", 404);
    if (bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new HttpError(`That image is too large to save. The limit is ${MAX_MEDIA_BYTES / 1_000_000} MB.`, 413);
    }
    const problem = imageUploadProblem(name, mime, bytes);
    if (problem) throw new HttpError(problem, 415);
    const directory = join(MEDIA_DIR, fileId);
    await mkdir(directory, { recursive: true });
    await writeAtomic(join(directory, name), bytes);
  }

  /** Read one of the short how-to recordings shipped with the bot. */
  async loadHelpVideo(filename: string): Promise<Uint8Array | null> {
    if (!isHelpVideoFile(filename)) return null;
    const directories = [join(DIST_DIR, "telegram-help"), join(projectRoot, "public", "telegram-help")];
    for (const directory of directories) {
      try {
        const bytes = new Uint8Array(await readFile(join(directory, filename)));
        if (bytes.byteLength > 0 && bytes.byteLength <= 50_000_000) return bytes;
      } catch {
        // A dev server may run before the first build puts the clip in dist.
      }
    }
    return null;
  }

  /** Store a Telegram submission outside any deck so it can be reviewed first. */
  async saveSharedMedia(bytes: Uint8Array, extension: string): Promise<string> {
    if (bytes.byteLength > MAX_MEDIA_BYTES) {
      throw new HttpError(`That image is too large to save. The limit is ${MAX_MEDIA_BYTES / 1_000_000} MB.`, 413);
    }
    const safeExtension = extension.toLowerCase() === "jpeg" ? "jpg" : extension.toLowerCase();
    if (!["png", "jpg"].includes(safeExtension)) {
      throw new HttpError("Only PNG and JPEG images can be stored.", 415);
    }
    const problem = imageUploadProblem(
      `shared.${safeExtension}`,
      safeExtension === "png" ? "image/png" : "image/jpeg",
      bytes,
    );
    if (problem) throw new HttpError(problem, 415);
    const directory = join(MEDIA_DIR, "_shared");
    await mkdir(directory, { recursive: true });
    const name = `telegram-${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}.${safeExtension}`;
    await writeAtomic(join(directory, name), bytes);
    return `/media/${name}`;
  }

  /** Delete a Telegram submission image that was rejected or aged out of the queue. */
  async deleteSharedMedia(src: string): Promise<void> {
    const match = /^\/media\/([\w.-]+)$/.exec(src);
    if (!match) return;
    await rm(join(MEDIA_DIR, "_shared", safeSegment(match[1])), { force: true });
  }

  /** Add an accepted Telegram image as a full-slide background at the end of the deck. */
  async addSubmissionSlide(src: string): Promise<string> {
    if (!/^\/media\/[\w.-]+$/.test(src)) throw new HttpError("That submission image is not available.", 400);
    const current = this.now;
    const slide: Slide = {
      id: `tg-${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`,
      hidden: false,
      background: src,
      boxes: [],
    };
    const existing = current.deck.slides.find(
      (item) => item.id.startsWith("tg-") && item.background === src,
    );
    if (existing) {
      // A previous approval may have added the slide before the queue write
      // failed. Re-saving the current room makes a retry safe and idempotent.
      await this.save(current);
      this.broadcast(current);
      // A retry may run after screen 1 got the slide but screen 2 did not.
      const alt = this.altState;
      if (!alt.deck.slides.some((item) => item.id === existing.id)) {
        const altNext = reduce(alt, {
          type: "insertSlide",
          afterId: alt.deck.slides.at(-1)?.id ?? null,
          slide: existing,
        });
        if (altNext !== alt) {
          await this.saveAlt(altNext);
          this.broadcastAlt(altNext);
          this.scheduleAutoplay("alt");
        }
      }
      return existing.id;
    }
    const last = current.deck.slides.at(-1);
    const next = reduce(current, { type: "insertSlide", afterId: last?.id ?? null, slide });
    if (next === current) throw new HttpError("This deck cannot accept another slide.", 400);
    const altCurrent = this.altState;
    const altNext = reduce(altCurrent, {
      type: "insertSlide",
      afterId: altCurrent.deck.slides.at(-1)?.id ?? null,
      slide,
    });
    await this.save(next);
    await this.saveAlt(altNext);
    this.broadcast(next);
    this.broadcastAlt(altNext);
    this.scheduleAutoplay("main");
    this.scheduleAutoplay("alt");
    return slide.id;
  }

  async readMedia(fileId: string, name: string): Promise<{ mime: string; bytes: Buffer } | null> {
    const target = join(MEDIA_DIR, fileId, name);
    const info = await stat(target).catch(() => null);
    if (!info?.isFile()) return null;
    return { mime: mediaType(name), bytes: await readFile(target) };
  }

  attach(socket: WebSocket, screen: Screen = "main"): void {
    (screen === "alt" ? this.altSockets : this.sockets).add(socket);
    this.living.add(socket);
    socket.on("pong", () => this.living.add(socket));
    socket.on("message", (data) => {
      void this.receive(data.toString(), screen);
    });
    socket.on("close", () => this.forget(socket));
    socket.on("error", () => this.forget(socket));
    socket.send(JSON.stringify({ type: "state", ...this.getState(screen) }));
  }

  /** Keeps idle lobby screens from being dropped by proxies, and clears dead ones. */
  keepAlive(): void {
    for (const socket of [...this.sockets, ...this.altSockets]) {
      if (!this.living.has(socket)) {
        this.forget(socket);
        socket.terminate();
        continue;
      }
      this.living.delete(socket);
      if (socket.readyState === WebSocket.OPEN) socket.ping();
    }
  }

  async flush(): Promise<void> {
    await Promise.all([this.writes, this.approvals.flush(), this.telegram.flush()]);
  }

  private forget(socket: WebSocket): void {
    this.sockets.delete(socket);
    this.altSockets.delete(socket);
    this.living.delete(socket);
  }

  private async receive(raw: string, screen: Screen): Promise<void> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!isClientMessage(parsed)) return;

    if (screen === "alt") {
      // A lobby or remote for screen 2 can move its own show but cannot edit the deck.
      if (!movesScreen(parsed)) return;
      const current = this.altState;
      const next = reduce(current, parsed);
      if (next === current) return;
      try {
        await this.saveAlt(next);
      } catch (error) {
        console.error(`slides: could not save screen 2: ${error instanceof Error ? error.message : "unknown error"}`);
        return;
      }
      this.broadcastAlt(next);
      this.scheduleAutoplay("alt");
      return;
    }

    const current = this.now;
    const next = reduce(current, parsed);
    if (next === current) return;
    try {
      await this.save(next);
    } catch (error) {
      console.error(`slides: could not save an edit: ${error instanceof Error ? error.message : "unknown error"}`);
      return;
    }
    this.broadcast(next);
    this.scheduleAutoplay("main");
    // Deck edits reach screen 2; its position, Hold, and Auto stay its own.
    if (!movesScreen(parsed)) await this.mirrorToAlt(parsed);
  }

  private async mirrorToAlt(message: ClientMessage): Promise<void> {
    const current = this.altState;
    const next = reduce(current, message);
    if (next === current) return;
    try {
      await this.saveAlt(next);
    } catch (error) {
      console.error(`slides: could not save screen 2: ${error instanceof Error ? error.message : "unknown error"}`);
      return;
    }
    this.broadcastAlt(next);
    this.scheduleAutoplay("alt");
  }

  /**
   * Autoplay lives on the server rather than in a browser tab, so each screen
   * keeps moving when no tab is open and has its own clock.
   */
  private scheduleAutoplay(screen: Screen): void {
    const state = this.getState(screen);
    const visible = visibleSlides(state.deck);
    const current = visible[state.index];
    const seconds = current?.advanceSeconds ?? state.deck.advanceSeconds ?? DEFAULT_ADVANCE_SECONDS;
    const running = state.autoplay && !state.hold && visible.length > 1;
    const key = running ? `${state.index}:${current?.id ?? ""}:${seconds}:${visible.length}` : "off";
    const slot = this.timers[screen];
    if (key === slot.key) return;
    slot.key = key;
    if (slot.timer) clearTimeout(slot.timer);
    slot.timer = null;
    if (!running) return;
    slot.timer = setTimeout(() => void this.tick(screen), seconds * 1000);
    slot.timer.unref();
  }

  private async tick(screen: Screen): Promise<void> {
    const slot = this.timers[screen];
    slot.timer = null;
    const state = this.getState(screen);
    if (!state.autoplay || state.hold) {
      slot.key = "off";
      return;
    }
    const visible = visibleSlides(state.deck);
    if (visible.length < 2) {
      slot.key = "off";
      return;
    }
    const current = Math.min(state.index, visible.length - 1);
    const next = reduce(state, { type: "index", index: (current + 1) % visible.length });
    if (next !== state) {
      try {
        if (screen === "alt") await this.saveAlt(next);
        else await this.save(next);
      } catch (error) {
        console.error(`slides: could not advance autoplay: ${error instanceof Error ? error.message : "unknown error"}`);
      }
      if (screen === "alt") this.broadcastAlt(next);
      else this.broadcast(next);
    }
    this.scheduleAutoplay(screen);
  }

  /** One-time copy of decks/media from an older appdata-only install. */
  private async migrateLegacyArchive(): Promise<void> {
    const marker = await stat(ARCHIVE_MIGRATION_FILE).catch(() => null);
    if (marker?.isFile()) return;
    let copied = 0;
    const copyTree = async (source: string, target: string): Promise<void> => {
      const entries = await readdir(source, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const from = join(source, entry.name);
        const to = join(target, entry.name);
        if (entry.isDirectory()) {
          await mkdir(to, { recursive: true });
          await copyTree(from, to);
        } else if (entry.isFile()) {
          const exists = await stat(to).catch(() => null);
          if (!exists) {
            await copyFile(from, to);
            copied += 1;
          }
        }
      }
    };
    await copyTree(join(DATA_DIR, "decks"), DECKS_DIR);
    await copyTree(join(DATA_DIR, "media"), MEDIA_DIR);
    const oldLibrary = join(DATA_DIR, "library.json");
    const newLibrary = join(SLIDES_ARCHIVE_DIR, "library.json");
    if (!(await stat(newLibrary).catch(() => null))) {
      try {
        await copyFile(oldLibrary, newLibrary);
        copied += 1;
      } catch {
        // No old library index.
      }
    }
    await writeAtomic(ARCHIVE_MIGRATION_FILE, JSON.stringify({ migratedAt: Date.now(), copied }));
    if (copied > 0) console.log(`slides: copied ${copied} legacy file(s) into ${SLIDES_ARCHIVE_DIR}`);
  }

  private async loadLibrary(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(LIBRARY_FILE, "utf8")) as { archived?: unknown };
      if (Array.isArray(raw?.archived)) {
        for (const id of raw.archived) {
          if (typeof id === "string" && /^[\w-]{1,40}$/.test(id)) this.archived.add(id);
        }
      }
    } catch {
      // No library index yet.
    }
  }

  private persistLibrary(): Promise<void> {
    return this.queue(() => writeAtomic(LIBRARY_FILE, JSON.stringify({ archived: [...this.archived] })));
  }

  private async scan(): Promise<void> {
    const names = await readdir(DECKS_DIR).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const file = join(DECKS_DIR, name);
      const id = name.slice(0, -".json".length);
      try {
        const [raw, info] = await Promise.all([readFile(file, "utf8"), stat(file)]);
        const deck = JSON.parse(raw) as Deck;
        this.files.set(id, {
          id,
          title: sanitizeTitle(deck?.title),
          updated: info.mtimeMs,
          slides: Array.isArray(deck?.slides) ? deck.slides.length : 0,
        });
      } catch (error) {
        console.warn(`slides: skipping unreadable deck ${name}: ${(error as Error).message}`);
      }
    }
  }

  /**
   * Screen 2 always shows the live deck, but keeps its own slide and Hold across
   * restarts. Its saved deck copy is replaced so both screens show the same slides.
   */
  private async loadAltState(main: RoomState): Promise<RoomState> {
    try {
      const stored = JSON.parse(await readFile(ALT_STATE_FILE, "utf8")) as Partial<RoomState>;
      if (!stored || typeof stored !== "object" || !stored.deck || !Array.isArray(stored.deck.slides)) {
        return screenState(main);
      }
      const alt: RoomState = {
        fileId: main.fileId,
        deck: structuredClone(main.deck),
        index: 0,
        hold: Boolean(stored.hold),
        autoplay: Boolean(stored.autoplay),
        heldDeck:
          stored.hold && stored.heldDeck && Array.isArray(stored.heldDeck.slides)
            ? stored.heldDeck
            : null,
        heldIndex: Number.isInteger(stored.heldIndex) ? (stored.heldIndex as number) : 0,
        rev: typeof stored.rev === "number" ? stored.rev : main.rev,
      };
      if (stored.fileId === main.fileId) {
        const savedIndex = Number.isInteger(stored.index) ? (stored.index as number) : 0;
        const previous = visibleSlides(stored.deck)[savedIndex];
        const index = previous
          ? visibleSlides(main.deck).findIndex((slide) => slide.id === previous.id)
          : -1;
        alt.index = index === -1 ? clampIndex(main.deck, savedIndex) : index;
      }
      alt.heldIndex = clampIndex(alt.heldDeck ?? alt.deck, alt.heldIndex);
      return alt;
    } catch {
      return screenState(main);
    }
  }

  private async loadState(): Promise<RoomState> {
    try {
      const stored = JSON.parse(await readFile(STATE_FILE, "utf8")) as Partial<RoomState>;
      if (!stored || typeof stored !== "object" || !stored.deck || !Array.isArray(stored.deck.slides)) {
        return initialState(seed.id);
      }
      return {
        fileId: typeof stored.fileId === "string" && stored.fileId ? stored.fileId : stored.deck.id || seed.id,
        deck: { ...stored.deck, slides: ensureAttendanceSlide(stored.deck.slides) },
        index: Number.isInteger(stored.index) ? (stored.index as number) : 0,
        hold: Boolean(stored.hold),
        autoplay: Boolean(stored.autoplay),
        heldDeck: stored.heldDeck ?? null,
        heldIndex: Number.isInteger(stored.heldIndex) ? (stored.heldIndex as number) : 0,
        rev: typeof stored.rev === "number" ? stored.rev : 1,
      };
    } catch {
      return initialState(seed.id);
    }
  }

  private save(state: RoomState): Promise<void> {
    this.state = state;
    this.telegram.noteDeck(state.deck);
    this.files.set(state.fileId, {
      id: state.fileId,
      title: sanitizeTitle(state.deck.title),
      updated: Date.now(),
      slides: state.deck.slides.length,
    });
    return this.queue(async () => {
      await writeAtomic(join(DECKS_DIR, `${state.fileId}.json`), JSON.stringify(state.deck));
      await writeAtomic(STATE_FILE, JSON.stringify(state));
    });
  }

  private saveAlt(state: RoomState): Promise<void> {
    this.alt = state;
    return this.queue(() => writeAtomic(ALT_STATE_FILE, JSON.stringify(state)));
  }

  private queue(task: () => Promise<void>): Promise<void> {
    const run = this.writes.then(task, task);
    this.writes = run.catch((error: Error) => {
      console.error(`slides: could not save: ${error.message}`);
    });
    return run;
  }

  private broadcast(state: RoomState): void {
    const payload = JSON.stringify({ type: "state", ...state });
    for (const socket of this.sockets) {
      if (socket.readyState === WebSocket.OPEN) socket.send(payload);
    }
  }

  private broadcastAlt(state: RoomState): void {
    const payload = JSON.stringify({ type: "state", ...state });
    for (const socket of this.altSockets) {
      if (socket.readyState === WebSocket.OPEN) socket.send(payload);
    }
  }
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(body);
}

function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      req.resume();
      reject(new HttpError("That request is too large.", 413));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    let settled = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      if (tooLarge) reject(new HttpError("That request is too large.", 413));
      else resolve(Buffer.concat(chunks));
    });
    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req, MAX_BODY_BYTES);
  if (body.byteLength === 0) return null;
  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw new HttpError("That request was not valid JSON.", 400);
  }
}

async function serveStatic(req: IncomingMessage, res: ServerResponse, pathname: string): Promise<void> {
  let requested: string;
  try {
    requested = decodeURIComponent(pathname);
  } catch {
    sendJson(res, 400, { error: "Bad path" });
    return;
  }
  if (requested.includes("\0")) {
    sendJson(res, 400, { error: "Bad path" });
    return;
  }
  const relative = requested.replace(/^\/+/, "");
  let file = resolve(DIST_DIR, relative || "index.html");
  if (file !== DIST_DIR && !file.startsWith(DIST_DIR + sep)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  if (file === DIST_DIR) file = join(DIST_DIR, "index.html");
  let info = await stat(file).catch(() => null);
  if (info?.isDirectory()) {
    file = join(file, "index.html");
    info = await stat(file).catch(() => null);
  }
  if (!info?.isFile()) {
    if (extname(relative)) {
      sendJson(res, 404, { error: "Not found" });
      return;
    }
    file = join(DIST_DIR, "index.html");
    info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      sendJson(res, 503, { error: "The app is not built yet. Run npm run build." });
      return;
    }
  }
  const cache = requested.startsWith("/assets/")
    ? "public, max-age=31536000, immutable"
    : requested.startsWith("/fonts/") || requested.startsWith("/media/")
      ? "public, max-age=86400"
      : "no-cache";
  res.writeHead(200, {
    "Content-Type": STATIC_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": cache,
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  await new Promise<void>((done, fail) => {
    const stream = createReadStream(file);
    stream.on("error", fail);
    stream.on("close", () => done());
    stream.pipe(res);
  });
}

const room = new Room();
try {
  await room.init();
} catch (error) {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "EACCES" || code === "EPERM") {
    console.error(
      `slides: cannot write to ${DATA_DIR} or ${SLIDES_ARCHIVE_DIR}. Both folders must be owned or writable by the user running the server.`,
    );
  }
  throw error;
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  if (pathname === "/api/health" && req.method === "GET") {
    sendJson(res, 200, { ok: true, decks: room.listFiles().length });
    return true;
  }

  if (pathname === "/api/fonts.css" && (req.method === "GET" || req.method === "HEAD")) {
    const css = designs.fontCss();
    res.writeHead(200, {
      "Content-Type": "text/css; charset=utf-8",
      "Content-Length": Buffer.byteLength(css),
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") res.end();
    else res.end(css);
    return true;
  }

  if (pathname === "/api/fonts") {
    if (req.method === "GET") {
      sendJson(res, 200, designs.listFonts());
      return true;
    }
    if (req.method === "POST") {
      const url = new URL(req.url ?? "/", "http://localhost");
      const bytes = await readBody(req, MAX_FONT_BYTES);
      sendJson(
        res,
        200,
        await designs.addFont({
          family: url.searchParams.get("family") ?? "",
          style: url.searchParams.get("style") ?? "normal",
          filename: url.searchParams.get("name") ?? "",
          bytes: new Uint8Array(bytes),
        }),
      );
      return true;
    }
  }

  const fontFile = pathname.match(/^\/api\/fonts\/file\/([\w.-]+)$/);
  if (fontFile && (req.method === "GET" || req.method === "HEAD")) {
    const found = await designs.readFont(safeSegment(fontFile[1]));
    if (!found) {
      sendJson(res, 404, { error: "Not found" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": found.mime,
      "Content-Length": found.bytes.byteLength,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    if (req.method === "HEAD") res.end();
    else res.end(found.bytes);
    return true;
  }

  const fontDelete = pathname.match(/^\/api\/fonts\/([\w-]+)$/);
  if (fontDelete && req.method === "DELETE") {
    await designs.deleteFont(safeSegment(fontDelete[1]));
    sendJson(res, 200, { ok: true });
    return true;
  }

  const sharedMedia = pathname.match(/^\/media\/([\w.-]+)$/);
  if (sharedMedia && (req.method === "GET" || req.method === "HEAD")) {
    const found = await room.readMedia("_shared", safeSegment(sharedMedia[1]));
    if (!found) {
      sendJson(res, 404, { error: "Not found" });
      return true;
    }
    res.writeHead(200, {
      "Content-Type": found.mime,
      "Content-Length": found.bytes.byteLength,
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": MEDIA_CSP,
    });
    if (req.method === "HEAD") res.end();
    else res.end(found.bytes);
    return true;
  }

  if (pathname === "/api/state" && req.method === "GET") {
    const url = new URL(req.url ?? "/", "http://localhost");
    sendJson(res, 200, room.getState(url.searchParams.get("screen") === "2" ? "alt" : "main"));
    return true;
  }

  if (pathname === "/api/approvals" && req.method === "GET") {
    sendJson(res, 200, room.approvals.queue());
    return true;
  }

  const approval = pathname.match(/^\/api\/approvals\/([\w-]+)\/(approve|trash|notify)$/);
  if (approval && req.method === "POST") {
    if (approval[2] === "notify") {
      sendJson(res, 200, await room.approvals.retryNotification(approval[1]));
    } else {
      sendJson(res, 200, await room.approvals.review(approval[1], approval[2] === "approve" ? "approve" : "trash"));
    }
    return true;
  }

  if (pathname === "/api/files") {
    if (req.method === "GET") {
      sendJson(res, 200, { current: room.getState().fileId, files: room.listFiles() });
      return true;
    }
    if (req.method === "POST") {
      const body = (await readJson(req)) as { title?: string } | null;
      sendJson(res, 200, await room.createFile(sanitizeTitle(body?.title)));
      return true;
    }
  }

  const archive = pathname.match(/^\/api\/files\/([\w-]+)\/archive$/);
  if (archive && req.method === "POST") {
    const body = (await readJson(req)) as { archived?: unknown } | null;
    if (typeof body?.archived !== "boolean") throw new HttpError("Say whether to archive or restore.", 400);
    await room.archiveFile(safeSegment(archive[1]), body.archived);
    sendJson(res, 200, { ok: true });
    return true;
  }

  const removeFile = pathname.match(/^\/api\/files\/([\w-]+)$/);
  if (removeFile && req.method === "DELETE") {
    await room.deleteFile(safeSegment(removeFile[1]));
    sendJson(res, 200, { ok: true });
    return true;
  }

  const copyFileMedia = pathname.match(/^\/api\/files\/([\w-]+)\/media\/copy$/);
  if (copyFileMedia && req.method === "POST") {
    const body = (await readJson(req)) as { srcs?: unknown } | null;
    sendJson(res, 200, { map: await designs.copyMedia("file", copyFileMedia[1], body?.srcs) });
    return true;
  }

  if (pathname === "/api/templates") {
    if (req.method === "GET") {
      sendJson(res, 200, designs.listTemplates());
      return true;
    }
    if (req.method === "POST") {
      const body = (await readJson(req)) as { name?: unknown; slidePoints?: unknown; slides?: unknown } | null;
      sendJson(res, 200, await designs.createTemplate(body));
      return true;
    }
  }

  if (pathname === "/api/templates/default" && req.method === "PUT") {
    const body = (await readJson(req)) as { id?: unknown } | null;
    if (body?.id !== null && typeof body?.id !== "string") {
      throw new HttpError("Choose a template or clear the default.", 400);
    }
    sendJson(res, 200, await designs.setDefaultTemplate(body.id));
    return true;
  }

  const copyTemplateMedia = pathname.match(/^\/api\/templates\/([\w-]+)\/media\/copy$/);
  if (copyTemplateMedia && req.method === "POST") {
    const body = (await readJson(req)) as { srcs?: unknown } | null;
    sendJson(res, 200, { map: await designs.copyMedia("template", copyTemplateMedia[1], body?.srcs) });
    return true;
  }

  const templateMedia = pathname.match(/^\/api\/templates\/([\w-]+)\/media\/([\w.-]+)$/);
  if (templateMedia && req.method === "PUT") {
    const bytes = await readBody(req, MAX_MEDIA_BYTES);
    const mime = String(req.headers["content-type"] ?? "application/octet-stream");
    await designs.saveTemplateMedia(
      safeSegment(templateMedia[1]),
      safeSegment(templateMedia[2]),
      mime,
      new Uint8Array(bytes),
    );
    sendJson(res, 200, { ok: true });
    return true;
  }

  const template = pathname.match(/^\/api\/templates\/([\w-]+)$/);
  if (template) {
    if (req.method === "PUT") {
      const body = (await readJson(req)) as { name?: unknown; slidePoints?: unknown; slides?: unknown } | null;
      sendJson(res, 200, await designs.updateTemplate(safeSegment(template[1]), body));
      return true;
    }
    if (req.method === "DELETE") {
      await designs.deleteTemplate(safeSegment(template[1]));
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  if (pathname === "/api/telegram") {
    if (req.method === "GET") {
      sendJson(res, 200, room.telegram.status());
      return true;
    }
    if (req.method === "PUT") {
      const body = (await readJson(req)) as { enabled?: unknown; token?: unknown; chatId?: unknown } | null;
      sendJson(res, 200, await room.telegram.update(body ?? {}));
      return true;
    }
  }

  if (pathname === "/api/telegram/discover" && req.method === "POST") {
    sendJson(res, 200, await room.telegram.discover());
    return true;
  }

  if (pathname === "/api/telegram/channel" && req.method === "POST") {
    const body = (await readJson(req)) as { chat?: unknown } | null;
    sendJson(res, 200, await room.telegram.channel(typeof body?.chat === "string" ? body.chat : ""));
    return true;
  }

  if (pathname === "/api/telegram/sync" && req.method === "POST") {
    sendJson(res, 200, await room.telegram.syncNow());
    return true;
  }

  const media = pathname.match(/^\/api\/(?:files\/([\w-]+)\/media|media\/([\w-]+))\/([\w.-]+)$/);
  if (media) {
    const fileId = safeSegment(media[1] || media[2]);
    const name = safeSegment(media[3]);
    if (req.method === "GET" || req.method === "HEAD") {
      const found = await room.readMedia(fileId, name);
      if (!found) {
        sendJson(res, 404, { error: "Not found" });
        return true;
      }
      res.writeHead(200, {
        "Content-Type": found.mime,
        "Content-Length": found.bytes.byteLength,
        "Cache-Control": "public, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": MEDIA_CSP,
      });
      if (req.method === "HEAD") res.end();
      else res.end(found.bytes);
      return true;
    }
    if (req.method === "PUT") {
      const bytes = await readBody(req, MAX_MEDIA_BYTES);
      const mime = String(req.headers["content-type"] ?? "application/octet-stream");
      await room.saveMedia(fileId, name, mime, new Uint8Array(bytes));
      sendJson(res, 200, { ok: true });
      return true;
    }
  }

  const open = pathname.match(/^\/api\/files\/([\w-]+)\/open$/);
  if (open && req.method === "POST") {
    const id = safeSegment(open[1]);
    const body = (await readJson(req)) as OpenBody | null;
    sendJson(res, 200, { ok: true, ...(await room.openFile(id, body)) });
    return true;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(res, 404, { error: "Not found" });
    return true;
  }

  return false;
}

function parseRequestUrl(req: IncomingMessage): URL {
  try {
    return new URL(req.url ?? "/", "http://localhost");
  } catch {
    return new URL("http://localhost/");
  }
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw?.split(",")[0]?.trim() || undefined;
}

function originKey(protocol: string, host: string): string | null {
  try {
    const url = new URL(`${protocol}//${host}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    const port = url.port || (url.protocol === "https:" ? "443" : "80");
    return `${url.protocol}//${url.hostname.toLowerCase()}:${port}`;
  } catch {
    return null;
  }
}

/** Browsers send Origin on WebSocket and state-changing requests. Allow same-origin and non-browser clients. */
function sameOrigin(req: IncomingMessage): boolean {
  const source = req.headers.origin ?? req.headers.referer;
  if (!source) return true;
  let sourceUrl: URL;
  try {
    sourceUrl = new URL(source);
  } catch {
    return false;
  }
  if (sourceUrl.protocol !== "http:" && sourceUrl.protocol !== "https:") return false;
  const sourceKey = originKey(sourceUrl.protocol, sourceUrl.host);
  if (!sourceKey) return false;
  const host = firstHeader(req.headers["x-forwarded-host"]) ?? req.headers.host;
  if (!host) return false;
  const forwardedProto = firstHeader(req.headers["x-forwarded-proto"])?.toLowerCase();
  const encrypted = Boolean((req.socket as { encrypted?: boolean }).encrypted);
  const protocol = forwardedProto ? `${forwardedProto}:` : encrypted ? "https:" : "http:";
  const expectedKey = originKey(protocol, host);
  return Boolean(expectedKey) && sourceKey === expectedKey;
}

const server = createServer((req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Content-Security-Policy", "frame-ancestors 'none'");
  const url = parseRequestUrl(req);
  if (!requestHostAllowed(req.headers.host, url.pathname, ALLOWED_HOSTS)) {
    sendJson(res, 421, { error: "Unknown host name." });
    return;
  }
  if (
    req.method &&
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    !sameOrigin(req)
  ) {
    sendJson(res, 403, { error: "Cross-site request blocked." });
    return;
  }
  void handleApi(req, res, url.pathname)
    .then(async (handled) => {
      if (!handled) await serveStatic(req, res, url.pathname);
    })
    .catch((error: unknown) => {
      if (
        error instanceof HttpError ||
        error instanceof TelegramError ||
        error instanceof ApprovalError ||
        error instanceof DesignError
      ) {
        sendJson(res, error.status, { error: error.message });
        return;
      }
      console.error(`slides: ${req.method} ${url.pathname} failed`, error);
      if (!res.headersSent) sendJson(res, 500, { error: "Something went wrong." });
      else res.end();
    });
});

const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY_BYTES });

server.on("upgrade", (req, socket, head) => {
  const url = parseRequestUrl(req);
  if (url.pathname !== "/api/room") {
    socket.destroy();
    return;
  }
  if (!hostAllowed(req.headers.host, ALLOWED_HOSTS)) {
    socket.write("HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return;
  }
  if (!sameOrigin(req)) {
    socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
    socket.destroy();
    return;
  }
  const screen = url.searchParams.get("screen") === "2" ? "alt" : "main";
  sockets.handleUpgrade(req, socket, head, (ws) => room.attach(ws, screen));
});

const heartbeat = setInterval(() => room.keepAlive(), 30_000);
heartbeat.unref();

server.listen(PORT, HOST, () => {
  console.log(`slides: listening on http://${HOST}:${PORT}`);
  console.log(`slides: dist ${DIST_DIR}`);
  console.log(`slides: data ${DATA_DIR}`);
  console.log(`slides: archive ${SLIDES_ARCHIVE_DIR}`);
  if (ALLOWED_HOSTS) {
    console.log(`slides: only answering to hosts: ${[...ALLOWED_HOSTS].join(", ") || "(loopback only)"}`);
  } else {
    console.warn("slides: WARNING: ALLOWED_HOSTS is not set, so DNS-rebinding protection is off.");
  }
  if (allowedUsers.ids) {
    console.log(`slides: Telegram submissions limited to ${allowedUsers.ids.size} approved user ID(s).`);
  } else {
    console.warn("slides: WARNING: TELEGRAM_ALLOWED_USER_IDS is not set, so anyone who finds the bot can submit slides.");
  }
  if (allowedUsers.ignored.length > 0) {
    console.warn(`slides: ignored invalid TELEGRAM_ALLOWED_USER_IDS entries: ${allowedUsers.ignored.join(", ")}`);
  }
});

async function shutdown(signal: string): Promise<void> {
  console.log(`slides: ${signal}, shutting down`);
  clearInterval(heartbeat);
  room.stop();
  for (const socket of sockets.clients) socket.close(1001, "server shutting down");
  server.close();
  await Promise.all([room.flush(), designs.flush()]);
  process.exit(0);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
