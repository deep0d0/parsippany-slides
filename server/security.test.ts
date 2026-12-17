import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ApprovalService } from "./approvals";
import { hostAllowed, parseAllowedHosts, requestHostAllowed } from "./host-guard";
import type { TelegramCallbackQuery, TelegramIncomingMessage, TelegramService } from "./telegram";
import {
  OPEN_POLICY,
  parseAllowedUserIds,
  parseMaxPendingPerUser,
  senderAllowed,
  type SubmissionPolicy,
} from "./telegram-access";

test("host guard: off when unset, strict when set", () => {
  assert.equal(parseAllowedHosts(undefined), null);
  assert.equal(parseAllowedHosts("  "), null);
  assert.equal(hostAllowed("anything.example", null), true);

  const allowed = parseAllowedHosts("Slides.local, 192.168.10.20");
  assert.equal(hostAllowed("slides.local:8080", allowed), true);
  assert.equal(hostAllowed("SLIDES.LOCAL.", allowed), true);
  assert.equal(hostAllowed("192.168.10.20:8080", allowed), true);
  // A rebinding page uses its own domain name as Host.
  assert.equal(hostAllowed("evil.example:8080", allowed), false);
  assert.equal(hostAllowed("slides.local.evil.example", allowed), false);
  assert.equal(hostAllowed("evil.example/slides.local", allowed), false);
  assert.equal(hostAllowed(undefined, allowed), false);
  assert.equal(hostAllowed("", allowed), false);
});

test("host guard: loopback is allowed only for the health check", () => {
  const allowed = parseAllowedHosts("slides.local");
  for (const host of ["127.0.0.1:8080", "localhost:8080", "[::1]:8080"]) {
    assert.equal(requestHostAllowed(host, "/api/health", allowed), true);
    assert.equal(requestHostAllowed(host, "/", allowed), false);
    assert.equal(requestHostAllowed(host, "/api/state", allowed), false);
    assert.equal(hostAllowed(host, allowed), false, "WebSocket upgrades do not get the loopback exception");
  }
});

test("host guard: a typo locks instead of opening", () => {
  const allowed = parseAllowedHosts("http://");
  assert.ok(allowed);
  assert.equal(allowed.size, 0);
  assert.equal(hostAllowed("slides.local", allowed), false);
});

test("telegram allow-list parsing fails closed", () => {
  assert.equal(parseAllowedUserIds(undefined).ids, null);
  assert.equal(parseAllowedUserIds("   ").ids, null);

  const good = parseAllowedUserIds("123456789, 987654321 42");
  assert.deepEqual([...(good.ids ?? [])].sort(), ["123456789", "42", "987654321"]);

  // Only junk entered: nobody is allowed, rather than everybody.
  const junk = parseAllowedUserIds("@john, abc");
  assert.ok(junk.ids);
  assert.equal(junk.ids.size, 0);
  assert.deepEqual(junk.ignored, ["@john", "abc"]);

  assert.equal(senderAllowed(5, null), true);
  assert.equal(senderAllowed(undefined, null), true);
  assert.equal(senderAllowed(5, new Set(["5"])), true);
  assert.equal(senderAllowed(6, new Set(["5"])), false);
  assert.equal(senderAllowed(undefined, new Set(["5"])), false);
});

test("per-user limit parsing", () => {
  assert.equal(parseMaxPendingPerUser(undefined), 5);
  assert.equal(parseMaxPendingPerUser(""), 5);
  assert.equal(parseMaxPendingPerUser("   "), 5);
  assert.equal(parseMaxPendingPerUser("abc"), 5);
  assert.equal(parseMaxPendingPerUser("0"), 1);
  assert.equal(parseMaxPendingPerUser("9999"), 50);
  assert.equal(parseMaxPendingPerUser("3"), 3);
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

async function setup(policy: SubmissionPolicy, seed?: unknown, failFirstSend = false) {
  const dir = await mkdtemp(join(tmpdir(), "slides-approvals-"));
  const file = join(dir, "approvals.json");
  if (seed !== undefined) await writeFile(file, JSON.stringify(seed));
  const sent: { chatId: string; text: string }[] = [];
  const deleted: string[] = [];
  let counter = 0;
  let failNext = failFirstSend;
  const telegram = {
    sendMessage: async (chatId: string, text: string) => {
      if (failNext) {
        failNext = false;
        throw new Error("Telegram offline");
      }
      sent.push({ chatId, text });
    },
    downloadFile: async () => PNG,
    answerCallbackQuery: async () => undefined,
    sendVideo: async () => undefined,
  } as unknown as TelegramService;
  const service = new ApprovalService(
    file,
    telegram,
    {
      saveSharedMedia: async () => `/media/telegram-${(counter += 1)}.png`,
      addSubmissionSlide: async () => "tg-slide",
      loadHelpVideo: async () => null,
      deleteSharedMedia: async (src) => {
        deleted.push(src);
      },
    },
    policy,
  );
  await service.load();
  return { service, sent, deleted, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

let nextMessage = 1;
function upload(userId: number, chatType = "private", isBot = false): TelegramIncomingMessage {
  return {
    message_id: (nextMessage += 1),
    chat: { id: userId, type: chatType },
    from: { id: userId, first_name: "Test", is_bot: isBot },
    document: { file_id: "f", file_name: "slide.png", mime_type: "image/png", file_size: PNG.byteLength },
  };
}

function helpTap(userId: number, chatType = "private", isBot = false): TelegramCallbackQuery {
  return {
    id: "callback-1",
    data: "help:export",
    from: { id: userId, first_name: "Test", is_bot: isBot },
    message: { message_id: 1, chat: { id: userId, type: chatType } },
  };
}

function storedSubmission(id: string, src: string, status: "approved" | "trashed") {
  return {
    id,
    src,
    fileName: `${id}.png`,
    mime: "image/png",
    submittedAt: 1,
    reviewedAt: 2,
    status,
    senderName: "Test",
    senderUsername: "",
    chatId: "1",
    messageId: 1,
    notificationState: "sent",
  };
}

test("a stranger is refused, told their ID once, and nothing is stored", async () => {
  const { service, sent, cleanup } = await setup({ allowedUserIds: new Set(["111"]), maxPendingPerUser: 5 });
  try {
    await service.ingest(upload(999));
    await service.ingest(upload(999));
    assert.equal(service.queue().pending.length, 0);
    assert.equal(sent.length, 1, "refusal is sent once, not on every message");
    assert.match(sent[0].text, /999/);
  } finally {
    await cleanup();
  }
});

test("an approved user can submit", async () => {
  const { service, cleanup } = await setup({ allowedUserIds: new Set(["111"]), maxPendingPerUser: 5 });
  try {
    await service.ingest(upload(111));
    assert.equal(service.queue().pending.length, 1);
  } finally {
    await cleanup();
  }
});

test("one person cannot fill the queue", async () => {
  const { service, sent, cleanup } = await setup({ allowedUserIds: null, maxPendingPerUser: 2 });
  try {
    await service.ingest(upload(7));
    await service.ingest(upload(7));
    await service.ingest(upload(7));
    assert.equal(service.queue().pending.length, 2);
    assert.match(sent.at(-1)?.text ?? "", /waiting for review/);
    await service.ingest(upload(8));
    assert.equal(service.queue().pending.length, 3, "another person is unaffected");
  } finally {
    await cleanup();
  }
});

test("group chats and bot messages are ignored", async () => {
  const { service, sent, cleanup } = await setup(OPEN_POLICY);
  try {
    await service.ingest(upload(5, "group"));
    await service.ingest(upload(5, "supergroup"));
    await service.ingest(upload(5, "private", true));
    assert.equal(service.queue().pending.length, 0);
    assert.equal(sent.length, 0);
  } finally {
    await cleanup();
  }
});

test("a rejected image is deleted; an approved one is kept", async () => {
  const { service, deleted, cleanup } = await setup(OPEN_POLICY);
  try {
    await service.ingest(upload(1));
    await service.ingest(upload(2));
    const [first, second] = service.queue().pending;
    await service.review(first.id, "trash");
    assert.deepEqual(deleted, [first.src]);
    await service.review(second.id, "approve");
    assert.deepEqual(deleted, [first.src], "approved art stays");
  } finally {
    await cleanup();
  }
});

test("a failed refusal message is retried on the next message", async () => {
  const warn = console.warn;
  console.warn = () => undefined;
  const { service, sent, cleanup } = await setup(
    { allowedUserIds: new Set(["111"]), maxPendingPerUser: 5 },
    undefined,
    true,
  );
  try {
    await service.ingest(upload(999));
    assert.equal(sent.length, 0);
    await service.ingest(upload(999));
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /999/);
  } finally {
    console.warn = warn;
    await cleanup();
  }
});

test("help buttons ignore strangers, group chats, and bots", async () => {
  const { service, sent, cleanup } = await setup({ allowedUserIds: new Set(["111"]), maxPendingPerUser: 5 });
  try {
    await service.handleCallback(helpTap(999));
    await service.handleCallback(helpTap(111, "group"));
    await service.handleCallback(helpTap(111, "private", true));
    assert.equal(sent.length, 0);
    await service.handleCallback(helpTap(111));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].chatId, "111");
  } finally {
    await cleanup();
  }
});

test("old rejected images are deleted on load; approved art stays", async () => {
  const { service, deleted, cleanup } = await setup(OPEN_POLICY, {
    submissions: [
      storedSubmission("old-trash", "/media/telegram-old-trash.png", "trashed"),
      storedSubmission("old-approved", "/media/telegram-old-approved.png", "approved"),
    ],
  });
  try {
    await service.flush();
    assert.deepEqual(deleted, ["/media/telegram-old-trash.png"]);
  } finally {
    await cleanup();
  }
});

test("trimmed rejected media is deleted after the queue saves", async () => {
  const entries = [
    storedSubmission("oldest-trash", "/media/telegram-oldest-trash.png", "trashed"),
    ...Array.from({ length: 249 }, (_, index) =>
      storedSubmission(`approved-${index}`, `/media/telegram-approved-${index}.png`, "approved"),
    ),
  ];
  const { service, deleted, cleanup } = await setup(OPEN_POLICY, { submissions: entries });
  try {
    await service.flush();
    deleted.length = 0; // Ignore the startup cleanup of the oldest rejected image.
    await service.ingest(upload(42));
    assert.deepEqual(deleted, ["/media/telegram-oldest-trash.png"]);
    assert.equal(service.queue().pending.length, 1);
    assert.equal(service.queue().reviewed.length, 249);
  } finally {
    await cleanup();
  }
});
