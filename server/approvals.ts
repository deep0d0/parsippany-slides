import { randomUUID } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, extname } from "node:path";
import type { ApprovalQueue, ApprovalStatus, ApprovalSubmission } from "../src/shared/types";
import { MAX_MEDIA_BYTES } from "../src/shared/types";
import type {
  TelegramCallbackQuery,
  TelegramIncomingMessage,
  TelegramSendOptions,
  TelegramService,
} from "./telegram";
import { OPEN_POLICY, senderAllowed, type SubmissionPolicy } from "./telegram-access";

/** The welcome, laid out for Telegram's HTML parse mode. */
export const SUBMISSION_GREETING_HTML = [
  "Jai Swāminārāyān.",
  "",
  "You have reached the <b>BAPS Parsippany Slides Bot</b>.",
  "",
  "Have something to send in to be shown for announcements? Upload your image as an <b>uncompressed file</b> (not photo) and it will be sent for review.",
  "",
  "If you need to add text on top of this image, please do so in <b>PowerPoint</b> and export as an image (<b>PNG or JPEG</b>).",
].join("\n");

/** Sent once a file is safely in the review queue. */
export const SUBMISSION_RECEIVED_HTML = [
  "<b>Thank you.</b>",
  "",
  "Your image has been received and is awaiting approval from the <b>AV Team</b>.",
  "",
  "Please notify the announcement team as well to make them aware of this announcement.",
].join("\n");

const HELP_EXPORT = "help:export";
const HELP_FILE = "help:file";
const START_OVER_BUTTON = "🔄 Send another slide";
const START_OVER_PATTERN = /^(?:🔄\s*)?send another (?:slide|request)$/i;
const WINDOWS_NOTE = "<i>Recorded on a Mac, so the steps may look slightly different on Windows.</i>";
const EXPORT_STEPS =
  "File → Export… on a Mac, or File → Save As on Windows, then choose PNG or JPEG.";
const FILE_STEPS =
  "Tap 📎 and choose <b>File</b>, then pick your PNG or JPEG. The <b>Photo</b> option compresses the image.";

const GREETING_BUTTONS = [
  [{ text: "🖼️ Export a slide as an image", callback_data: HELP_EXPORT }],
  [{ text: "📎 Send as a file, not a photo", callback_data: HELP_FILE }],
];

type HelpVideo = { filename: string; caption: string; fallback: string };

const HELP_VIDEOS = new Map<string, HelpVideo>([
  [
    HELP_EXPORT,
    {
      filename: "export-slide.mp4",
      caption: `<b>Export a slide from PowerPoint</b>\n\n${WINDOWS_NOTE}\n\n${EXPORT_STEPS}`,
      fallback: `<b>Export a slide from PowerPoint</b>\n\n${WINDOWS_NOTE}\n\nThe video could not be sent right now. ${EXPORT_STEPS}`,
    },
  ],
  [
    HELP_FILE,
    {
      filename: "send-as-file.mp4",
      caption: `<b>Send a slide as a file, not a photo</b>\n\n${WINDOWS_NOTE}\n\n${FILE_STEPS}`,
      fallback: `<b>Send a slide as a file, not a photo</b>\n\n${WINDOWS_NOTE}\n\nThe video could not be sent right now. ${FILE_STEPS}`,
    },
  ],
]);

export function isHelpVideoFile(filename: string): boolean {
  return [...HELP_VIDEOS.values()].some((video) => video.filename === filename);
}

const PHOTO_HELP =
  "Telegram compresses photos. Please send the slide as a file instead — attach it as a document so it stays uncompressed.";
const FORMAT_HELP =
  "Please send a PNG or JPEG image as a file (not a photo). If you added text, export the slide from PowerPoint as an image first.";
const TOO_LARGE = `That file is too large. Please send an image under ${MAX_MEDIA_BYTES / 1_000_000} MB.`;
const DOWNLOAD_FAILED = "I could not download that file. Please try sending it again.";
const SAVE_FAILED = "I could not save that file. Please try sending it again.";
const QUEUE_FULL =
  "The review queue is full right now. Please try again after the AV team has reviewed some slides.";
const USER_LIMIT =
  "You already have several slides waiting for review. Please wait until the AV team has reviewed them, then send more.";
const denied = (userId: number | undefined) =>
  `This bot only accepts slides from approved volunteers.${userId ? ` Your Telegram ID is ${userId}.` : ""} Please send that number to the slide team to be added.`;
const NOTIFY_FAILED =
  "The review was saved, but Telegram could not notify the submitter. You may need to contact them directly.";

const MAX_ENTRIES = 250;
const MAX_PENDING = 100;

export type ApprovalAction = "approve" | "trash";

type ApprovalHost = {
  saveSharedMedia: (bytes: Uint8Array, extension: string) => Promise<string>;
  addSubmissionSlide: (src: string) => Promise<string>;
  loadHelpVideo: (filename: string) => Promise<Uint8Array | null>;
  /** Remove a stored submission image that no slide uses. */
  deleteSharedMedia: (src: string) => Promise<void>;
};

type StoredSubmission = {
  id: string;
  src: string;
  fileName: string;
  mime: string;
  submittedAt: number;
  status: ApprovalStatus;
  senderName: string;
  senderUsername: string;
  chatId: string;
  messageId: number;
  caption?: string;
  slideId?: string;
  notificationState?: "pending" | "sent" | "failed";
  reviewedAt?: number;
  notifyError?: string;
};

type Stored = { submissions: StoredSubmission[] };

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
};

export class ApprovalError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.name = "ApprovalError";
  }
}

function imageDetails(name: string | undefined, mime: string | undefined): { extension: string; mime: string } | null {
  const sourceExtension = extname(name ?? "").slice(1).toLowerCase();
  const normalizedMime = (mime ?? "").split(";")[0].trim().toLowerCase();
  const extensionMime = IMAGE_TYPES[sourceExtension];
  const mimeExtension = MIME_EXTENSIONS[normalizedMime];
  if (!extensionMime && !mimeExtension) return null;
  if (extensionMime && mimeExtension && IMAGE_TYPES[mimeExtension] !== extensionMime) return null;
  const extension = sourceExtension || mimeExtension;
  const normalizedExtension = extension === "jpeg" ? "jpg" : extension;
  return { extension: normalizedExtension, mime: IMAGE_TYPES[normalizedExtension] ?? extensionMime };
}

function cleanFileName(name: string | undefined): string {
  const cleaned = basename(name ?? "slide")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[\\/:*?"<>|]/g, "-")
    .trim()
    .slice(0, 140);
  return cleaned || "slide";
}

function senderName(message: TelegramIncomingMessage): string {
  const name = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ").trim();
  if (name) return name;
  if (message.from?.username) return message.from.username;
  if (message.from?.id) return `Telegram user ${message.from.id}`;
  return "Telegram guest";
}

function isMessageId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

type BotUser = { id?: number; is_bot?: boolean } | undefined;

function isPrivatePerson(chatType: string | undefined, from: BotUser): boolean {
  return chatType === "private" && !from?.is_bot;
}

function mayUseBot(chatType: string | undefined, from: BotUser, policy: SubmissionPolicy): boolean {
  return isPrivatePerson(chatType, from) && senderAllowed(from?.id, policy.allowedUserIds);
}

export class ApprovalService {
  private entries: StoredSubmission[] = [];
  private saveQueue: Promise<void> = Promise.resolve();
  private loaded = false;
  private readonly reviewing = new Set<string>();
  private readonly notifying = new Set<string>();
  private readonly cleanupTasks = new Set<Promise<void>>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** When each refused person was last told, so strangers cannot make the bot chatty. */
  private readonly deniedAt = new Map<string, number>();

  constructor(
    private readonly file: string,
    private readonly telegram: TelegramService,
    private readonly host: ApprovalHost,
    private readonly policy: SubmissionPolicy = OPEN_POLICY,
  ) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as Partial<Stored>;
      if (raw && Array.isArray(raw.submissions)) {
        this.entries = raw.submissions.flatMap((entry) => {
          if (
            !entry ||
            typeof entry.id !== "string" ||
            typeof entry.src !== "string" ||
            !entry.src.startsWith("/media/") ||
            typeof entry.fileName !== "string" ||
            typeof entry.submittedAt !== "number" ||
            !["pending", "approved", "trashed"].includes(entry.status) ||
            typeof entry.chatId !== "string" ||
            !isMessageId(entry.messageId)
          ) {
            return [];
          }
          return [
            {
              ...entry,
              fileName: cleanFileName(entry.fileName),
              mime: typeof entry.mime === "string" ? entry.mime : "image/png",
              senderName: typeof entry.senderName === "string" ? entry.senderName : "Telegram guest",
              senderUsername: typeof entry.senderUsername === "string" ? entry.senderUsername : "",
              ...(typeof entry.caption === "string" && entry.caption ? { caption: entry.caption.slice(0, 1_000) } : {}),
            },
          ];
        });
      }
    } catch {
      // No submissions yet.
    }
    this.loaded = true;
    // Rejected images are not needed again. Clear any left from earlier versions.
    const stale = this.entries.filter((entry) => entry.status === "trashed");
    if (stale.length > 0) void this.discardEntries(stale);
    if (this.entries.some((entry) => entry.status !== "pending" && entry.notificationState === "pending")) {
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        void this.retryPendingNotifications();
      }, 1_500);
    }
  }

  stop(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  queue(): ApprovalQueue {
    const pending = this.entries
      .filter((entry) => entry.status === "pending")
      .sort((a, b) => a.submittedAt - b.submittedAt)
      .map((entry) => this.view(entry));
    const reviewed = this.entries
      .filter((entry) => entry.status !== "pending")
      .sort((a, b) => (b.reviewedAt ?? b.submittedAt) - (a.reviewedAt ?? a.submittedAt))
      .map((entry) => this.view(entry));
    return { pending, reviewed };
  }

  async ingest(message: TelegramIncomingMessage): Promise<void> {
    if (!this.loaded) return;
    const chatId = String(message.chat.id);
    // Slides come from one person talking to the bot. Ignore groups and other bots.
    if (!mayUseBot(message.chat.type, message.from, this.policy)) {
      if (isPrivatePerson(message.chat.type, message.from)) await this.refuse(chatId, message.from?.id);
      return;
    }
    const text = message.text?.trim() ?? "";
    if (START_OVER_PATTERN.test(text) || /^\/start(?:@\w+)?(?:\s|$)/i.test(text)) {
      await this.welcome(chatId);
      return;
    }
    if (Array.isArray(message.photo) && message.photo.length > 0) {
      await this.reply(chatId, PHOTO_HELP);
      return;
    }

    const document = message.document;
    if (!document) return;
    if (this.entries.some((entry) => entry.chatId === chatId && entry.messageId === message.message_id)) {
      return;
    }
    const waiting = this.entries.filter((entry) => entry.status === "pending");
    if (waiting.filter((entry) => entry.chatId === chatId).length >= this.policy.maxPendingPerUser) {
      await this.reply(chatId, USER_LIMIT);
      return;
    }
    if (waiting.length >= MAX_PENDING) {
      await this.reply(chatId, QUEUE_FULL);
      return;
    }

    const fileName = cleanFileName(document.file_name);
    const details = imageDetails(document.file_name, document.mime_type);
    if (!details) {
      await this.reply(chatId, FORMAT_HELP);
      return;
    }
    if (typeof document.file_size === "number" && document.file_size > MAX_MEDIA_BYTES) {
      await this.reply(chatId, TOO_LARGE);
      return;
    }

    let bytes: Uint8Array;
    try {
      bytes = await this.telegram.downloadFile(document.file_id);
    } catch (error) {
      console.warn(`approvals: could not download ${fileName}: ${error instanceof Error ? error.message : "unknown error"}`);
      await this.reply(chatId, DOWNLOAD_FAILED);
      return;
    }
    if (bytes.byteLength < 8 || bytes.byteLength > MAX_MEDIA_BYTES) {
      await this.reply(chatId, bytes.byteLength > MAX_MEDIA_BYTES ? TOO_LARGE : DOWNLOAD_FAILED);
      return;
    }

    let src: string;
    try {
      src = await this.host.saveSharedMedia(bytes, details.extension);
    } catch (error) {
      console.warn(`approvals: could not save ${fileName}: ${error instanceof Error ? error.message : "unknown error"}`);
      await this.reply(chatId, SAVE_FAILED);
      return;
    }

    this.entries.push({
      id: randomUUID(),
      src,
      fileName,
      mime: details.mime,
      submittedAt: Date.now(),
      status: "pending",
      senderName: senderName(message),
      senderUsername: message.from?.username ?? "",
      chatId,
      messageId: message.message_id,
      ...(message.caption?.trim() ? { caption: message.caption.trim().slice(0, 1_000) } : {}),
    });
    const discarded = this.trim();
    try {
      await this.persist();
    } catch (error) {
      console.error(`approvals: could not save the queue: ${error instanceof Error ? error.message : "unknown error"}`);
      await this.reply(chatId, SAVE_FAILED);
      return;
    }
    await this.discardEntries(discarded);
    await this.replyHtml(chatId, SUBMISSION_RECEIVED_HTML, {
      keyboard: [[START_OVER_BUTTON]],
    });
  }

  /** Send the recorded how-to for a welcome button. */
  async handleCallback(query: TelegramCallbackQuery): Promise<void> {
    const chatId = query.message ? String(query.message.chat.id) : "";
    const help = query.data ? HELP_VIDEOS.get(query.data) : undefined;
    try {
      await this.telegram.answerCallbackQuery(query.id);
    } catch (error) {
      console.warn(
        `approvals: could not answer a button tap: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
    if (!chatId || !help) return;
    // Ignore help taps from group chats, bots, and people not on the allow-list.
    if (!mayUseBot(query.message?.chat.type, query.from, this.policy)) return;

    let bytes: Uint8Array | null = null;
    try {
      bytes = await this.host.loadHelpVideo(help.filename);
    } catch (error) {
      console.warn(
        `approvals: could not read ${help.filename}: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
    if (bytes) {
      try {
        await this.telegram.sendVideo(chatId, bytes, help.filename, help.caption);
        return;
      } catch (error) {
        console.warn(
          `approvals: could not send ${help.filename}: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    }
    await this.replyHtml(chatId, help.fallback);
  }

  private async welcome(chatId: string): Promise<void> {
    await this.send(chatId, SUBMISSION_GREETING_HTML, { html: true, inline: GREETING_BUTTONS });
  }

  async review(
    id: string,
    action: ApprovalAction,
  ): Promise<{ ok: true; status: ApprovalStatus; warning?: string }> {
    if (this.reviewing.has(id)) throw new ApprovalError("That review is already being saved.", 409);
    this.reviewing.add(id);
    try {
      const entry = this.entries.find((item) => item.id === id);
      if (!entry) throw new ApprovalError("That submission is no longer in the queue.", 404);
      if (action !== "approve" && action !== "trash") throw new ApprovalError("Choose accept or trash.", 400);

      const finalStatus: ApprovalStatus = action === "approve" ? "approved" : "trashed";
      if (entry.status !== "pending") {
        // A retry after a lost response or a queue write failure should not add
        // a second slide or send a second notification.
        if (entry.status !== finalStatus) throw new ApprovalError("That submission has already been reviewed.", 409);
      } else {
        if (action === "approve") {
          entry.slideId = await this.host.addSubmissionSlide(entry.src);
          entry.status = "approved";
        } else {
          entry.status = "trashed";
        }
        entry.reviewedAt = Date.now();
        entry.notifyError = undefined;
        entry.notificationState = "pending";
        await this.persist();
      }
      if (entry.status === "trashed") await this.discardEntries([entry]);
      const warning = entry.notificationState === "sent" ? undefined : await this.notifyEntry(entry);
      return { ok: true, status: entry.status, ...(warning ? { warning } : {}) };
    } finally {
      this.reviewing.delete(id);
    }
  }

  async retryNotification(id: string): Promise<{ ok: true; warning?: string }> {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry) throw new ApprovalError("That submission is no longer in the queue.", 404);
    if (entry.status === "pending") throw new ApprovalError("Review the submission first.", 400);
    if (entry.notificationState === "sent") return { ok: true };
    const warning = await this.notifyEntry(entry);
    return { ok: true, ...(warning ? { warning } : {}) };
  }

  async flush(): Promise<void> {
    await this.saveQueue;
    while (this.cleanupTasks.size > 0) await Promise.all([...this.cleanupTasks]);
  }

  private view(entry: StoredSubmission): ApprovalSubmission {
    return {
      id: entry.id,
      src: entry.src,
      fileName: entry.fileName,
      mime: entry.mime,
      submittedAt: entry.submittedAt,
      status: entry.status,
      senderName: entry.senderName,
      senderUsername: entry.senderUsername,
      ...(entry.caption ? { caption: entry.caption } : {}),
      ...(entry.reviewedAt ? { reviewedAt: entry.reviewedAt } : {}),
      ...(entry.notifyError ? { notifyError: entry.notifyError } : {}),
    };
  }

  private notice(entry: StoredSubmission): string {
    return entry.status === "approved"
      ? `Your slide "${entry.fileName}" was approved and added to the BAPS Parsippany announcement slides.`
      : `Your slide "${entry.fileName}" was not approved for the BAPS Parsippany announcement slides.`;
  }

  private async notifyEntry(entry: StoredSubmission): Promise<string | undefined> {
    if (this.notifying.has(entry.id)) return "A notification is already being sent.";
    this.notifying.add(entry.id);
    let warning: string | undefined;
    try {
      await this.telegram.sendMessage(entry.chatId, this.notice(entry));
      entry.notificationState = "sent";
      entry.notifyError = undefined;
    } catch (error) {
      entry.notificationState = "failed";
      entry.notifyError = error instanceof Error ? error.message.slice(0, 300) : "Could not notify the submitter.";
      warning = NOTIFY_FAILED;
    } finally {
      this.notifying.delete(entry.id);
      await this.persist().catch((error: unknown) => {
        console.error(
          `approvals: could not save notification status: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      });
    }
    return warning;
  }

  private async retryPendingNotifications(): Promise<void> {
    for (const entry of this.entries.filter(
      (item) => item.status !== "pending" && item.notificationState === "pending",
    )) {
      await this.notifyEntry(entry);
    }
  }

  /** Drop old reviewed entries and return the rejected images that can be deleted. */
  private trim(): StoredSubmission[] {
    const discarded: StoredSubmission[] = [];
    while (this.entries.length > MAX_ENTRIES) {
      const index = this.entries.findIndex(
        (entry) => entry.status !== "pending" && entry.notificationState !== "pending",
      );
      if (index === -1) break;
      const [removed] = this.entries.splice(index, 1);
      // An approved image belongs to a slide now. Anything else is safe to delete.
      if (removed.status !== "approved") discarded.push(removed);
    }
    return discarded;
  }

  /** Delete submission images and track completion so shutdown can wait for them. */
  private discardEntries(entries: StoredSubmission[]): Promise<void> {
    const tasks = entries.map((entry) => {
      const task = this.discardMedia(entry).finally(() => this.cleanupTasks.delete(task));
      this.cleanupTasks.add(task);
      return task;
    });
    return Promise.all(tasks).then(() => undefined);
  }

  /** Delete a rejected or expired submission image. A failure only leaves a file behind. */
  private async discardMedia(entry: StoredSubmission): Promise<void> {
    try {
      await this.host.deleteSharedMedia(entry.src);
    } catch (error) {
      console.warn(
        `approvals: could not delete ${entry.src}: ${error instanceof Error ? error.message : "unknown error"}`,
      );
    }
  }

  /** Tell a person who is not on the list how to get added, at most once an hour. */
  private async refuse(chatId: string, userId: number | undefined): Promise<void> {
    const now = Date.now();
    const last = this.deniedAt.get(chatId) ?? 0;
    if (now - last < 3_600_000) return;
    if (this.deniedAt.size > 1_000) this.deniedAt.clear();
    if (await this.send(chatId, denied(userId), {})) this.deniedAt.set(chatId, now);
  }

  private async reply(chatId: string, message: string): Promise<void> {
    await this.send(chatId, message, {});
  }

  private async replyHtml(
    chatId: string,
    message: string,
    options: Omit<TelegramSendOptions, "html"> = {},
  ): Promise<void> {
    await this.send(chatId, message, { html: true, ...options });
  }

  private async send(chatId: string, message: string, options: TelegramSendOptions): Promise<boolean> {
    try {
      await this.telegram.sendMessage(chatId, message, options);
      return true;
    } catch (error) {
      console.warn(`approvals: could not message ${chatId}: ${error instanceof Error ? error.message : "unknown error"}`);
      return false;
    }
  }

  private persist(): Promise<void> {
    const snapshot = JSON.stringify({ submissions: this.entries }, null, 2);
    const temp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const write = this.saveQueue.then(async () => {
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(temp, snapshot, { mode: 0o600 });
        await rename(temp, this.file);
        await chmod(this.file, 0o600).catch(() => undefined);
      } finally {
        await rm(temp, { force: true }).catch(() => undefined);
      }
    });
    this.saveQueue = write.catch(() => undefined);
    return write;
  }
}
