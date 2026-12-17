/**
 * Who may submit slides through the Telegram bot.
 *
 * Anyone who finds a bot can message it. Without an allow-list a stranger can
 * fill the review queue and the disk. TELEGRAM_ALLOWED_USER_IDS limits
 * submissions to known volunteers; a per-person cap limits any one account.
 */

export type SubmissionPolicy = {
  /** Telegram user IDs allowed to submit. null means anyone who finds the bot. */
  allowedUserIds: ReadonlySet<string> | null;
  /** Most slides one person may have waiting for review at once. */
  maxPendingPerUser: number;
};

export const DEFAULT_MAX_PENDING_PER_USER = 5;

export const OPEN_POLICY: SubmissionPolicy = {
  allowedUserIds: null,
  maxPendingPerUser: DEFAULT_MAX_PENDING_PER_USER,
};

/**
 * Read a list such as "123456789, 987654321" (commas or spaces).
 * Returns ids null when the setting is empty (open to everyone). A non-empty
 * setting with no valid numeric ID returns an empty set, so a typo locks the
 * bot instead of silently opening it.
 */
export function parseAllowedUserIds(value: string | undefined): { ids: Set<string> | null; ignored: string[] } {
  const parts = (value ?? "").split(/[\s,]+/).filter(Boolean);
  if (parts.length === 0) return { ids: null, ignored: [] };
  const ids = new Set<string>();
  const ignored: string[] = [];
  for (const part of parts) {
    if (/^\d{1,15}$/.test(part)) ids.add(part);
    else ignored.push(part);
  }
  return { ids, ignored };
}

export function parseMaxPendingPerUser(value: string | undefined): number {
  const trimmed = value?.trim();
  if (!trimmed) return DEFAULT_MAX_PENDING_PER_USER;
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed)) return DEFAULT_MAX_PENDING_PER_USER;
  return Math.min(50, Math.max(1, parsed));
}

export function senderAllowed(userId: number | undefined, allowed: ReadonlySet<string> | null): boolean {
  if (allowed === null) return true;
  return typeof userId === "number" && allowed.has(String(userId));
}
