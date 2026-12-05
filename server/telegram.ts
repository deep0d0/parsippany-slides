import { createHash, randomUUID } from "node:crypto";
import { chmod, readFile, rename, rm, writeFile } from "node:fs/promises";
import { buildDigest, digestBody, digestSlides } from "../src/shared/digest";
import { visibleSlides, type Deck, type TelegramStatus } from "../src/shared/types";

const API = (process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org").replace(/\/$/, "");
const IDLE_MS = 5 * 60 * 1000;
const MAX_PENDING_MS = 45 * 60 * 1000;
const MESSAGE_LIMIT = 3900;

export class TelegramError extends Error {
  status: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

type Stored = {
  token: string;
  chatId: string;
  chatTitle: string;
  enabled: boolean;
  messageIds: number[];
  lastBodyHash: string;
  lastSyncedBodyHash: string;
  pendingSince: number;
  lastContentAt: number;
  lastSyncedAt: number;
  lastError: string;
  updateOffset: number;
  lastChannel: Chat | null;
};

type Input = {
  enabled?: unknown;
  token?: unknown;
  chatId?: unknown;
};

type Chat = { id: number; title?: string; type: string; username?: string; first_name?: string };
type User = {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
};
type Document = {
  file_id: string;
  file_name?: string;
  mime_type?: string;
  file_size?: number;
};
type Message = {
  message_id: number;
  date?: number;
  chat: Chat;
  from?: User;
  text?: string;
  caption?: string;
  document?: Document;
  photo?: unknown[];
};
export type TelegramIncomingMessage = Message;
type CallbackQuery = {
  id: string;
  from?: User;
  message?: Message;
  data?: string;
};
export type TelegramCallbackQuery = CallbackQuery;
export type TelegramInlineButton = { text: string; callback_data: string };
export type TelegramSendOptions = {
  html?: boolean;
  inline?: TelegramInlineButton[][];
  keyboard?: string[][];
};
type Sent = { message_id: number };
type Update = {
  update_id?: number;
  message?: Message;
  callback_query?: CallbackQuery;
  channel_post?: { chat?: Chat };
  my_chat_member?: { chat?: Chat };
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function bodyHash(body: string): string {
  return createHash("sha256").update(body).digest("hex");
}

function splitMessage(value: string): string[] {
  if (value.length <= MESSAGE_LIMIT) return [value];
  const parts: string[] = [];
  let current = "";
  for (const line of value.split("\n")) {
    if (line.length > MESSAGE_LIMIT) {
      if (current) {
        parts.push(current);
        current = "";
      }
      for (let at = 0; at < line.length; at += MESSAGE_LIMIT) parts.push(line.slice(at, at + MESSAGE_LIMIT));
      continue;
    }
    if (current && current.length + line.length + 1 > MESSAGE_LIMIT) {
      parts.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  if (current) parts.push(current);
  return parts;
}

function canReplace(description: string): boolean {
  return /message to edit not found|message can't be edited|message_id_invalid|message to delete not found/i.test(
    description,
  );
}

export class TelegramService {
  private config: Stored = {
    token: "",
    chatId: "",
    chatTitle: "",
    enabled: false,
    messageIds: [],
    lastBodyHash: "",
    lastSyncedBodyHash: "",
    pendingSince: 0,
    lastContentAt: 0,
    lastSyncedAt: 0,
    lastError: "",
    updateOffset: 0,
    lastChannel: null,
  };
  private loaded = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private saveQueue: Promise<void> = Promise.resolve();
  private syncing = false;
  private channelCandidates: Chat[] = [];
  private inbox: ((message: TelegramIncomingMessage) => Promise<void>) | null = null;
  private callback: ((query: TelegramCallbackQuery) => Promise<void>) | null = null;
  private polling = false;
  private pollingPaused = false;
  private stopping = false;
  private pollAbort: AbortController | null = null;
  private pollPromise: Promise<void> | null = null;
  private retryWait: { finish: () => void } | null = null;
  private inboxLastError = "";
  private inboxLastSuccessAt = 0;
  private discovering: Promise<TelegramStatus> | null = null;

  constructor(
    private readonly file: string,
    private readonly getDeck: () => Deck | null,
  ) {}

  async load(): Promise<void> {
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as Partial<Stored>;
      if (raw && typeof raw === "object") {
        this.config = {
          token: text(raw.token),
          chatId: text(raw.chatId),
          chatTitle: text(raw.chatTitle),
          enabled: raw.enabled === true,
          messageIds: Array.isArray(raw.messageIds)
            ? raw.messageIds.filter((id): id is number => Number.isInteger(id) && id > 0)
            : [],
          lastBodyHash: text(raw.lastBodyHash),
          lastSyncedBodyHash:
            text(raw.lastSyncedBodyHash) ||
            (typeof raw.lastSyncedAt === "number" &&
            raw.lastSyncedAt > 0 &&
            (typeof raw.lastContentAt !== "number" || raw.lastContentAt <= raw.lastSyncedAt)
              ? text(raw.lastBodyHash)
              : ""),
          pendingSince: typeof raw.pendingSince === "number" ? raw.pendingSince : 0,
          lastContentAt: typeof raw.lastContentAt === "number" ? raw.lastContentAt : 0,
          lastSyncedAt: typeof raw.lastSyncedAt === "number" ? raw.lastSyncedAt : 0,
          lastError: text(raw.lastError),
          updateOffset:
            typeof raw.updateOffset === "number" && Number.isInteger(raw.updateOffset) && raw.updateOffset >= 0
              ? raw.updateOffset
              : 0,
          lastChannel:
            raw.lastChannel &&
            typeof raw.lastChannel.id === "number" &&
            typeof raw.lastChannel.type === "string"
              ? {
                  id: raw.lastChannel.id,
                  type: raw.lastChannel.type,
                  title: text(raw.lastChannel.title),
                  username: text(raw.lastChannel.username),
                }
              : null,
        };
        if (this.config.lastChannel?.type === "channel") {
          this.channelCandidates = [this.config.lastChannel];
        }
      }
    } catch {
      // No saved settings yet, or the file is unreadable. Start empty.
    }
    this.loaded = true;
    this.schedulePendingSync();
    this.ensurePolling();
  }

  stop(): void {
    this.stopping = true;
    this.pollAbort?.abort();
    this.retryWait?.finish();
    this.clearTimer();
  }

  async flush(): Promise<void> {
    await this.saveQueue;
  }

  /** Register the handler for incoming private messages and start long polling. */
  setInbox(handler: (message: TelegramIncomingMessage) => Promise<void>): void {
    this.inbox = handler;
    this.ensurePolling();
  }

  /** Register the handler for inline keyboard buttons such as the help videos. */
  setCallbackHandler(handler: (query: TelegramCallbackQuery) => Promise<void>): void {
    this.callback = handler;
  }

  async sendMessage(chatId: string, message: string, options: TelegramSendOptions = {}): Promise<void> {
    // Telegram allows one reply markup per message; inline buttons take priority.
    const markup = options.inline
      ? { inline_keyboard: options.inline }
      : options.keyboard
        ? {
            keyboard: options.keyboard.map((row) => row.map((label) => ({ text: label }))),
            resize_keyboard: true,
            is_persistent: true,
          }
        : null;
    await this.call("sendMessage", {
      chat_id: chatId,
      text: message,
      disable_web_page_preview: true,
      ...(options.html ? { parse_mode: "HTML" } : {}),
      ...(markup ? { reply_markup: markup } : {}),
    });
  }

  async sendVideo(chatId: string, bytes: Uint8Array, filename: string, caption: string): Promise<void> {
    const form = new FormData();
    form.set("chat_id", chatId);
    form.set("caption", caption);
    form.set("parse_mode", "HTML");
    form.set("supports_streaming", "true");
    form.set("video", new Blob([bytes.slice().buffer], { type: "video/mp4" }), filename);
    await this.request("sendVideo", { method: "POST", body: form }, 120_000);
  }

  async answerCallbackQuery(id: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: id });
  }

  async downloadFile(fileId: string): Promise<Uint8Array> {
    this.requireToken();
    const file = await this.call<{ file_path?: string; file_size?: number }>("getFile", { file_id: fileId }, 30_000);
    if (!file.file_path) throw new TelegramError("Telegram did not return a file path.", 502);
    const response = await fetch(`${API}/file/bot${this.config.token}/${file.file_path}`, {
      signal: AbortSignal.timeout(30_000),
    }).catch((error: Error) => {
      throw new TelegramError(`Could not download the image: ${error.message}`, 502);
    });
    if (!response.ok) {
      throw new TelegramError(`Telegram returned HTTP ${response.status} for the image.`, 502);
    }
    return new Uint8Array(await response.arrayBuffer());
  }

  status(): TelegramStatus {
    const deck = this.getDeck();
    const tagged = deck ? digestSlides(deck).length : 0;
    return {
      enabled: this.config.enabled,
      tokenSet: Boolean(this.config.token),
      chatId: this.config.chatId,
      chatTitle: this.config.chatTitle,
      messageCount: this.config.messageIds.length,
      lastSyncedAt: this.config.lastSyncedAt,
      lastContentAt: this.config.lastContentAt,
      lastError: this.config.lastError,
      nextRunAt: this.config.enabled && this.configured() ? this.nextRunAt() : 0,
      digest: deck ? buildDigest(deck, this.config.lastContentAt || Date.now()) : "",
      tagged,
      visible: deck ? visibleSlides(deck).length : 0,
      inboxPolling: this.polling,
      inboxLastError: this.inboxLastError,
      inboxLastSuccessAt: this.inboxLastSuccessAt,
    };
  }

  /** Called after any room change; only sponsor-visible content counts as a change. */
  noteDeck(deck: Deck): void {
    if (!this.loaded) return;
    const body = digestBody(deck);
    const hash = bodyHash(body);
    if (hash === this.config.lastBodyHash) return;
    this.config.lastBodyHash = hash;
    this.config.lastContentAt = body ? Date.now() : 0;
    if (body && hash !== this.config.lastSyncedBodyHash) {
      if (!this.config.pendingSince) this.config.pendingSince = Date.now();
    } else {
      this.config.pendingSince = 0;
    }
    void this.save().catch((error: unknown) => {
      console.error("telegram: could not save digest state", error);
    });
    if (body && this.config.enabled && this.configured()) this.schedulePendingSync();
    else this.clearTimer();
  }

  async update(input: Input): Promise<TelegramStatus> {
    const nextToken = text(input.token);
    const nextChat = text(input.chatId);
    const previousToken = this.config.token;
    if (typeof input.enabled === "boolean") this.config.enabled = input.enabled;

    if (typeof input.token === "string" && nextToken !== this.config.token) {
      const previousBot = this.config.token.split(":")[0];
      const nextBot = nextToken.split(":")[0];
      const sameBot = Boolean(previousBot && nextBot && previousBot === nextBot);
      this.config.token = nextToken;
      this.config.updateOffset = 0;
      this.config.lastChannel = null;
      this.channelCandidates = [];
      if (!sameBot) {
        this.config.messageIds = [];
        this.config.lastSyncedBodyHash = "";
        this.config.pendingSince = 0;
        this.config.lastSyncedAt = 0;
      }
      this.config.lastError = "";
    }

    if (typeof input.chatId === "string" && nextChat !== this.config.chatId) {
      this.config.chatId = nextChat;
      this.config.chatTitle = "";
      this.config.lastChannel = null;
      this.config.messageIds = [];
      this.config.lastBodyHash = "";
      this.config.lastSyncedBodyHash = "";
      this.config.pendingSince = 0;
      this.config.lastContentAt = 0;
      this.config.lastSyncedAt = 0;
      this.config.lastError = "";
    }

    if (!this.config.token) {
      this.config.enabled = false;
      this.config.messageIds = [];
    }
    if (!this.config.chatId) {
      this.config.enabled = false;
      this.config.messageIds = [];
      this.config.chatTitle = "";
    }

    await this.save();
    if (this.config.token !== previousToken) await this.restartPolling();
    if (this.config.enabled && this.configured()) this.schedulePendingSync(1200);
    else this.clearTimer();
    return this.status();
  }

  async discover(): Promise<TelegramStatus> {
    this.requireToken();
    if (this.discovering) return this.discovering;
    const run = this.discoverOnce();
    this.discovering = run;
    try {
      return await run;
    } finally {
      if (this.discovering === run) this.discovering = null;
    }
  }

  private async discoverOnce(): Promise<TelegramStatus> {
    const cachedChannel = () => this.channelCandidates.filter((chat) => chat.type === "channel").at(-1);
    if (!cachedChannel()) {
      // Give a live poll a moment to receive a recent channel post. Only one
      // getUpdates request can run at a time, otherwise Telegram returns 409.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    }
    if (!cachedChannel()) {
      await this.pausePolling();
      try {
        // Start at zero so discovery still works after the inbox has saved a
        // newer update offset. This call is read-only and does not advance it.
        const updates = await this.call<Update[]>("getUpdates", {
          offset: 0,
          limit: 100,
          timeout: 0,
          allowed_updates: ["channel_post", "my_chat_member"],
        });
        for (const update of updates ?? []) this.rememberChannel(update);
      } finally {
        this.resumePolling();
      }
    }
    let found = cachedChannel();
    if (!found && this.config.chatId) {
      // After a restart the update that introduced the channel may already be
      // behind the saved offset. The saved channel ID still lets discovery work.
      const saved = await this.call<Chat>("getChat", { chat_id: this.config.chatId }).catch(() => null);
      if (saved?.type === "channel") found = saved;
    }
    if (!found) {
      throw new TelegramError(
        "No channel post found. Add the bot as a channel administrator with Post Messages, post once in the channel, then try again.",
        400,
      );
    }
    await this.setChannel(found);
    return this.status();
  }

  async channel(value: string): Promise<TelegramStatus> {
    this.requireToken();
    const chat = text(value);
    if (!chat) throw new TelegramError("Enter a channel @username or numeric ID.");
    const found = await this.call<Chat>("getChat", { chat_id: chat });
    if (found.type !== "channel") throw new TelegramError("That chat is not a channel.");
    await this.setChannel(found);
    return this.status();
  }

  async syncNow(): Promise<TelegramStatus> {
    await this.sync(true);
    return this.status();
  }

  private async setChannel(chat: Chat): Promise<void> {
    const id = String(chat.id);
    this.config.chatId = id;
    this.config.chatTitle = text(chat.title) || (chat.username ? `@${chat.username}` : id);
    this.config.lastChannel = chat;
    this.config.messageIds = [];
    this.config.lastBodyHash = "";
    this.config.lastSyncedBodyHash = "";
    this.config.pendingSince = 0;
    this.config.lastContentAt = 0;
    this.config.lastSyncedAt = 0;
    this.config.lastError = "";
    await this.save();
  }

  private configured(): boolean {
    return Boolean(this.config.token && this.config.chatId);
  }

  private requireToken(): void {
    if (!this.config.token) throw new TelegramError("Add a bot token first.");
  }

  private nextRunAt(): number {
    const deck = this.getDeck();
    if (!deck) return 0;
    const body = digestBody(deck);
    if (!body || bodyHash(body) === this.config.lastSyncedBodyHash) return 0;
    const now = Date.now();
    const pendingAt = this.config.pendingSince || this.config.lastContentAt || now;
    const idleAt = (this.config.lastContentAt || now) + IDLE_MS;
    const capAt = (this.config.lastSyncedAt || pendingAt) + MAX_PENDING_MS;
    return Math.max(now, Math.min(idleAt, capAt));
  }

  /**
   * Waits for the editor to go quiet for five minutes. If edits keep coming,
   * the 45-minute cap keeps the channel from going stale indefinitely.
   */
  private schedulePendingSync(overrideDelay?: number): void {
    this.clearTimer();
    if (!this.config.enabled || !this.configured()) return;
    const deck = this.getDeck();
    if (!deck) return;
    const body = digestBody(deck);
    if (!body) return;
    const hash = bodyHash(body);
    if (hash === this.config.lastSyncedBodyHash) {
      this.config.pendingSince = 0;
      return;
    }
    const now = Date.now();
    if (!this.config.pendingSince) {
      this.config.pendingSince = this.config.lastContentAt || now;
    }
    const idleAt = (this.config.lastContentAt || now) + IDLE_MS;
    const capAt = (this.config.lastSyncedAt || this.config.pendingSince) + MAX_PENDING_MS;
    const due = overrideDelay === undefined ? Math.min(idleAt, capAt) : now + overrideDelay;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sync(false).catch(() => undefined);
    }, Math.max(0, due - now));
    this.timer.unref();
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async sync(manual: boolean): Promise<void> {
    if (!this.configured()) {
      if (manual) throw new TelegramError("Add a bot token and choose the channel first.");
      return;
    }
    if (!manual && !this.config.enabled) return;
    if (this.syncing) return;
    this.syncing = true;
    let completed = false;
    try {
      const deck = this.getDeck();
      if (!deck) return;
      const body = digestBody(deck);
      if (!body) {
        this.config.lastError = "No visible slides are tagged for the sponsorship digest.";
        await this.save();
        if (manual) throw new TelegramError(this.config.lastError);
        return;
      }
      const hash = bodyHash(body);
      if (hash !== this.config.lastBodyHash) {
        this.config.lastBodyHash = hash;
        this.config.lastContentAt = Date.now();
      }
      if (!manual && hash === this.config.lastSyncedBodyHash) {
        this.config.pendingSince = 0;
        this.config.lastError = "";
        await this.save();
        completed = true;
        return;
      }
      const at = this.config.lastContentAt || Date.now();
      const parts = splitMessage(buildDigest(deck, at));
      const oldIds = [...this.config.messageIds];
      const newIds: number[] = [];

      for (let index = 0; index < parts.length; index += 1) {
        const oldId = oldIds[index];
        if (oldId) {
          try {
            await this.call("editMessageText", {
              chat_id: this.config.chatId,
              message_id: oldId,
              text: parts[index],
              disable_web_page_preview: true,
            });
            newIds.push(oldId);
            continue;
          } catch (error) {
            if (!(error instanceof TelegramError) || !canReplace(error.message)) throw error;
            await this.call("deleteMessage", {
              chat_id: this.config.chatId,
              message_id: oldId,
            }).catch(() => undefined);
          }
        }
        const sent = await this.call<Sent>("sendMessage", {
          chat_id: this.config.chatId,
          text: parts[index],
          disable_notification: true,
          disable_web_page_preview: true,
        });
        if (!sent?.message_id) throw new TelegramError("Telegram did not return a message ID.", 502);
        newIds.push(sent.message_id);
      }

      for (const extra of oldIds.slice(parts.length)) {
        await this.call("deleteMessage", {
          chat_id: this.config.chatId,
          message_id: extra,
        }).catch(() => undefined);
      }

      this.config.messageIds = newIds;
      this.config.lastSyncedBodyHash = hash;
      this.config.pendingSince = 0;
      this.config.lastSyncedAt = Date.now();
      this.config.lastError = "";
      await this.save();
      completed = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not update the Telegram post.";
      this.config.lastError = message;
      await this.save();
      throw error;
    } finally {
      this.syncing = false;
      if (completed && this.config.enabled) this.schedulePendingSync();
    }
  }

  private rememberChannel(update: Update): void {
    const chat = update.channel_post?.chat ?? update.my_chat_member?.chat;
    if (!chat?.id) return;
    this.channelCandidates = [
      ...this.channelCandidates.filter((item) => item.id !== chat.id),
      chat,
    ].slice(-5);
    if (chat.type === "channel" && this.config.lastChannel?.id !== chat.id) {
      this.config.lastChannel = chat;
      void this.save().catch((error: unknown) => {
        console.error("telegram: could not save the discovered channel", error);
      });
    }
  }

  private ensurePolling(): void {
    if (
      !this.loaded ||
      !this.inbox ||
      !this.config.token ||
      this.stopping ||
      this.pollingPaused ||
      this.polling
    ) {
      return;
    }
    this.polling = true;
    this.pollPromise = this.pollLoop().finally(() => {
      this.polling = false;
      this.pollPromise = null;
    });
  }

  private async pollLoop(): Promise<void> {
    let waitMs = 1_000;
    while (!this.stopping && !this.pollingPaused && this.config.token) {
      const controller = new AbortController();
      this.pollAbort = controller;
      try {
        const updates = await this.call<Update[]>(
          "getUpdates",
          {
            offset: this.config.updateOffset,
            timeout: 10,
            allowed_updates: ["message", "callback_query", "channel_post", "my_chat_member"],
          },
          25_000,
          controller.signal,
        );
        waitMs = 1_000;
        this.inboxLastError = "";
        this.inboxLastSuccessAt = Date.now();
        for (const update of updates ?? []) {
          await this.handleUpdate(update);
          if (this.stopping || this.pollingPaused) break;
        }
      } catch (error) {
        if (this.stopping || this.pollingPaused || controller.signal.aborted) break;
        this.inboxLastError = error instanceof Error ? error.message : "Could not reach Telegram.";
        console.error(`[telegram] inbox polling failed: ${this.inboxLastError}`);
        await this.waitForRetry(waitMs, controller.signal);
        waitMs = Math.min(30_000, waitMs * 2);
      } finally {
        if (this.pollAbort === controller) this.pollAbort = null;
      }
    }
  }

  private async handleUpdate(update: Update): Promise<void> {
    this.rememberChannel(update);
    if (update.message && this.inbox) {
      try {
        await this.inbox(update.message);
      } catch (error) {
        console.error(
          `[telegram] could not handle update ${update.update_id ?? "unknown"}: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    }
    if (update.callback_query && this.callback) {
      try {
        await this.callback(update.callback_query);
      } catch (error) {
        console.error(
          `[telegram] could not handle a button tap: ${error instanceof Error ? error.message : "unknown error"}`,
        );
      }
    }
    if (typeof update.update_id === "number") {
      this.config.updateOffset = Math.max(this.config.updateOffset, update.update_id + 1);
    }
    await this.save();
  }

  private async pausePolling(): Promise<void> {
    this.pollingPaused = true;
    this.pollAbort?.abort();
    this.retryWait?.finish();
    await this.pollPromise?.catch(() => undefined);
  }

  private waitForRetry(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        if (this.retryWait?.finish === finish) this.retryWait = null;
        resolve();
      };
      timer = setTimeout(finish, ms);
      this.retryWait = { finish };
      signal.addEventListener("abort", finish, { once: true });
    });
  }

  private resumePolling(): void {
    this.pollingPaused = false;
    this.ensurePolling();
  }

  private async restartPolling(): Promise<void> {
    this.pollAbort?.abort();
    this.retryWait?.finish();
    await this.pollPromise?.catch(() => undefined);
    this.ensurePolling();
  }

  private async call<T = unknown>(
    method: string,
    payload: Record<string, unknown>,
    timeoutMs = 20_000,
    signal?: AbortSignal,
  ): Promise<T> {
    return this.request<T>(
      method,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      timeoutMs,
      signal,
    );
  }

  private async request<T>(
    method: string,
    init: RequestInit,
    timeoutMs = 20_000,
    signal?: AbortSignal,
  ): Promise<T> {
    this.requireToken();
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const response = await fetch(`${API}/bot${this.config.token}/${method}`, {
      ...init,
      signal: combined,
    }).catch((error: Error) => {
      throw new TelegramError(`Could not reach Telegram: ${error.message}`, 502);
    });
    const data = (await response.json().catch(() => null)) as
      | { ok?: boolean; result?: T; description?: string }
      | null;
    if (data?.ok === true) return data.result as T;
    const description = text(data?.description) || `Telegram returned HTTP ${response.status}.`;
    if (/message is not modified/i.test(description)) return undefined as T;
    const status = response.status === 401 ? 400 : response.status === 403 ? 403 : 502;
    throw new TelegramError(description, status);
  }

  private save(): Promise<void> {
    const snapshot = JSON.stringify(this.config, null, 2);
    const temp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
    const write = this.saveQueue.then(async () => {
      try {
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
