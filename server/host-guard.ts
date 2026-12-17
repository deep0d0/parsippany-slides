/**
 * Host-header allow-list.
 *
 * The same-origin check compares Origin with Host. A DNS-rebinding page sends
 * matching values (both are the attacker's domain), so it passes. Refusing any
 * Host that is not one of the server's own names closes that gap.
 */

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Lower-case host name without port or trailing dot, or null when unusable. */
export function normalizeHost(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /[\s/\\@?#]/.test(trimmed)) return null;
  try {
    const hostname = new URL(`http://${trimmed}`).hostname.toLowerCase().replace(/\.$/, "");
    return hostname || null;
  } catch {
    return null;
  }
}

/**
 * Read a comma-separated list such as "slides.local,192.168.10.20".
 * Returns null when the setting is empty (guard off). A non-empty setting that
 * contains no usable name returns an empty set, which refuses every non-loopback
 * request, so a typo never silently turns the guard off.
 */
export function parseAllowedHosts(value: string | undefined): Set<string> | null {
  const parts = (value ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return null;
  const names = new Set<string>();
  for (const part of parts) {
    const name = normalizeHost(part);
    if (name) names.add(name);
  }
  return names;
}

/** True when the request's Host header is allowed. Loopback is opt-in for HTTP health checks only. */
export function hostAllowed(
  hostHeader: string | undefined,
  allowed: ReadonlySet<string> | null,
  allowLoopback = false,
): boolean {
  if (!allowed) return true;
  const host = normalizeHost(hostHeader);
  if (!host) return false;
  return allowed.has(host) || (allowLoopback && LOOPBACK.has(host));
}

/** Allow loopback only for the health endpoint so container health checks work. */
export function requestHostAllowed(
  hostHeader: string | undefined,
  pathname: string,
  allowed: ReadonlySet<string> | null,
): boolean {
  return hostAllowed(hostHeader, allowed, pathname === "/api/health");
}
