import { useCallback, useEffect, useRef, useState } from "react";
import type { ApprovalQueue, ApprovalSubmission, TelegramStatus } from "../shared/types";

type ReviewAction = "approve" | "trash";

async function loadQueue(): Promise<ApprovalQueue> {
  const response = await fetch("/api/approvals", { cache: "no-store" });
  const data = (await response.json().catch(() => null)) as (ApprovalQueue & { error?: string }) | null;
  if (!response.ok) throw new Error(data?.error || "The approval queue did not answer.");
  if (!data || !Array.isArray(data.pending) || !Array.isArray(data.reviewed)) {
    throw new Error("The approval queue did not answer.");
  }
  return data;
}

async function loadTelegram(): Promise<TelegramStatus | null> {
  try {
    const response = await fetch("/api/telegram", { cache: "no-store" });
    if (!response.ok) return null;
    return (await response.json()) as TelegramStatus;
  } catch {
    return null;
  }
}

async function postReview(
  id: string,
  action: ReviewAction | "notify",
): Promise<{ ok: true; warning?: string }> {
  const response = await fetch(`/api/approvals/${encodeURIComponent(id)}/${action}`, {
    method: "POST",
  });
  const data = (await response.json().catch(() => null)) as
    | { ok?: boolean; warning?: string; error?: string }
    | null;
  if (!response.ok || !data?.ok) throw new Error(data?.error || "The review could not be saved.");
  return { ok: true, ...(data.warning ? { warning: data.warning } : {}) };
}

function when(value: number): string {
  return new Date(value).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function Submitter({ item }: { item: ApprovalSubmission }) {
  return (
    <p className="approval-submitter">
      <span>{item.senderName}</span>
      {item.senderUsername ? <span className="approval-handle">@{item.senderUsername}</span> : null}
    </p>
  );
}

function PreviewButton({ item, onOpen }: { item: ApprovalSubmission; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="approval-preview"
      onClick={onOpen}
      aria-label={`View the full 16:9 crop of ${item.fileName}`}
    >
      <img src={item.src} alt={`Slide uploaded by ${item.senderName}`} loading="lazy" />
      <span className="approval-preview-hint">View full crop</span>
    </button>
  );
}

function DecisionActions({
  item,
  busy,
  confirm,
  onDecide,
  onConfirm,
  onCancel,
}: {
  item: ApprovalSubmission;
  busy: string | null;
  confirm: string | null;
  onDecide: (item: ApprovalSubmission, action: ReviewAction) => void;
  onConfirm: (id: string) => void;
  onCancel: () => void;
}) {
  if (confirm === item.id) {
    return (
      <div className="approval-confirm" role="group" aria-label="Confirm trash">
        <p>Trash this slide and notify {item.senderName}?</p>
        <div className="approval-confirm-actions">
          <button type="button" className="approval-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="approval-trash"
            disabled={busy !== null}
            onClick={() => onDecide(item, "trash")}
          >
            {busy === `${item.id}:trash` ? "Trashing…" : "Yes, trash"}
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="approval-actions">
      <button
        type="button"
        className="approval-accept"
        disabled={busy !== null}
        onClick={() => onDecide(item, "approve")}
      >
        {busy === `${item.id}:approve` ? "Accepting…" : "Accept"}
      </button>
      <button
        type="button"
        className="approval-trash"
        disabled={busy !== null}
        onClick={() => onConfirm(item.id)}
      >
        Trash
      </button>
    </div>
  );
}

function SubmissionCard({
  item,
  reviewed,
  busy,
  confirm,
  onDecide,
  onConfirm,
  onCancel,
  onOpen,
  onRetry,
}: {
  item: ApprovalSubmission;
  reviewed?: boolean;
  busy: string | null;
  confirm: string | null;
  onDecide: (item: ApprovalSubmission, action: ReviewAction) => void;
  onConfirm: (id: string) => void;
  onCancel: () => void;
  onOpen: (item: ApprovalSubmission) => void;
  onRetry: (item: ApprovalSubmission) => void;
}) {
  const withheld = reviewed && item.status === "trashed";
  return (
    <article className={reviewed ? "approval-card is-reviewed" : "approval-card"}>
      {withheld ? (
        <div className="approval-preview is-withheld" role="img" aria-label="Rejected slide image hidden">
          <span>Not added to the deck</span>
        </div>
      ) : (
        <PreviewButton item={item} onOpen={() => onOpen(item)} />
      )}
      <div className="approval-body">
        <div className="approval-head">
          <Submitter item={item} />
          <span className="approval-time">{when(reviewed ? item.reviewedAt ?? item.submittedAt : item.submittedAt)}</span>
        </div>
        <p className="approval-file" title={item.fileName}>
          {item.fileName}
        </p>
        {item.caption ? (
          <p className="approval-caption" title={item.caption}>
            {item.caption}
          </p>
        ) : null}
        {reviewed ? (
          <>
            <div className="approval-result">
              <span className={item.status === "approved" ? "approval-status is-approved" : "approval-status is-trashed"}>
                {item.status === "approved" ? "Accepted" : "Trashed"}
              </span>
              {item.status === "approved" ? <span>Added to the deck</span> : null}
            </div>
            {item.notifyError ? (
              <div className="approval-warning">
                <p title={item.notifyError}>Notification not delivered.</p>
                <button
                  type="button"
                  className="approval-retry"
                  disabled={busy !== null}
                  onClick={() => onRetry(item)}
                >
                  {busy === `${item.id}:notify` ? "Sending…" : "Retry message"}
                </button>
              </div>
            ) : null}
          </>
        ) : (
          <DecisionActions
            item={item}
            busy={busy}
            confirm={confirm}
            onDecide={onDecide}
            onConfirm={onConfirm}
            onCancel={onCancel}
          />
        )}
      </div>
    </article>
  );
}

export function Approvals() {
  const [queue, setQueue] = useState<ApprovalQueue | null>(null);
  const [telegram, setTelegram] = useState<TelegramStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [preview, setPreview] = useState<ApprovalSubmission | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const alive = useRef(true);

  const refresh = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    setError("");
    try {
      const [next, telegramStatus] = await Promise.all([loadQueue(), loadTelegram()]);
      if (alive.current) {
        setQueue(next);
        setTelegram(telegramStatus);
      }
    } catch (caught) {
      if (alive.current) setError(caught instanceof Error ? caught.message : "Could not load the queue.");
    } finally {
      if (alive.current && !quiet) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = "Slide submissions — Slides";
    return () => {
      document.title = previousTitle;
    };
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = window.setInterval(() => void refresh(true), 5_000);
    return () => {
      alive.current = false;
      window.clearInterval(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!preview) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPreview(null);
        setConfirm(null);
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [preview]);

  const decide = async (item: ApprovalSubmission, action: ReviewAction) => {
    setBusy(`${item.id}:${action}`);
    setError("");
    setNotice("");
    try {
      const result = await postReview(item.id, action);
      setConfirm(null);
      setPreview(null);
      setNotice(
        result.warning ||
          (action === "approve"
            ? `Accepted “${item.fileName}”. It was added to the end of the live deck and ${item.senderName} was notified.`
            : `Trashed “${item.fileName}”. ${item.senderName} was notified.`),
      );
      await refresh(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That review could not be saved.");
    } finally {
      setBusy(null);
    }
  };

  const retry = async (item: ApprovalSubmission) => {
    setBusy(`${item.id}:notify`);
    setError("");
    setNotice("");
    try {
      const result = await postReview(item.id, "notify");
      setNotice(result.warning || `Notification sent to ${item.senderName}.`);
      await refresh(true);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The notification could not be sent.");
    } finally {
      setBusy(null);
    }
  };

  const openPreview = (item: ApprovalSubmission) => {
    setConfirm(null);
    setPreview(item);
  };

  const pending = queue?.pending ?? [];
  const reviewed = queue?.reviewed ?? [];
  const failedNotifications = reviewed.filter((item) => item.notifyError).length;
  const visibleHistory = [
    ...reviewed.filter((item) => item.notifyError),
    ...reviewed.filter((item) => !item.notifyError).slice(0, 30),
  ];

  useEffect(() => {
    if (failedNotifications > 0) setHistoryOpen(true);
  }, [failedNotifications]);
  const botWarning = !telegram
    ? null
    : !telegram.tokenSet
      ? "The Telegram bot token is not configured. Add it under Digest in the editor."
      : !telegram.inboxPolling
        ? "The Telegram bot is not polling. Check the server or re-save the bot token."
        : telegram.inboxLastError
          ? `The Telegram bot is not receiving messages: ${telegram.inboxLastError}`
          : null;
  const countLabel = queue
    ? pending.length
      ? `${pending.length} waiting`
      : "Queue clear"
    : loading
      ? "Loading…"
      : error
        ? "Unavailable"
        : "Queue";
  const countClass = queue && pending.length ? "approvals-count is-waiting" : !queue && error ? "approvals-count is-unavailable" : "approvals-count";

  return (
    <main className="approvals">
      <header className="approvals-top">
        <div>
          <p className="approvals-kicker">BAPS Parsippany</p>
          <h1>Slide submissions</h1>
          <p className="approvals-sub">
            Telegram uploads wait here until AV accepts them. Only accepted slides are added to the live deck.
          </p>
        </div>
        <div className="approvals-top-actions">
          <span className={countClass}>{countLabel}</span>
          <a className="approvals-back" href="/">
            Back to editor
          </a>
        </div>
      </header>

      {botWarning ? (
        <p className="approvals-bot-warning" role="status">
          {botWarning}
        </p>
      ) : null}
      {failedNotifications ? (
        <div className="approvals-delivery-warning" role="alert">
          <p>
            {failedNotifications === 1
              ? "One submitter was not notified."
              : `${failedNotifications} submitters were not notified.`}
          </p>
          <button
            type="button"
            className="approvals-show-failed"
            onClick={() => {
              setHistoryOpen(true);
              document.getElementById("reviewed")?.scrollIntoView({ behavior: "smooth", block: "start" });
            }}
          >
            Review delivery issues
          </button>
        </div>
      ) : null}
      {notice ? (
        <p className="approvals-notice" role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className="approvals-error" role="alert">
          {error}
        </p>
      ) : null}

      <section className="approvals-section" aria-labelledby="waiting-title">
        <div className="approvals-section-head">
          <h2 id="waiting-title">Waiting for review</h2>
          <button type="button" className="approvals-refresh" onClick={() => void refresh()} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
        {!queue && loading ? <p className="approvals-empty">Loading the queue…</p> : null}
        {queue && pending.length === 0 ? (
          <div className="approvals-empty">
            <p>No slides are waiting.</p>
            <p className="hint">
              Send an image as a file to the Telegram bot and it will appear here for review.
            </p>
          </div>
        ) : null}
        {pending.length ? (
          <div className="approvals-grid">
            {pending.map((item) => (
              <SubmissionCard
                key={item.id}
                item={item}
                busy={busy}
                confirm={confirm}
                onDecide={(target, action) => void decide(target, action)}
                onConfirm={setConfirm}
                onCancel={() => setConfirm(null)}
                onOpen={openPreview}
                onRetry={(target) => void retry(target)}
              />
            ))}
          </div>
        ) : null}
      </section>

      {reviewed.length ? (
        <details
          id="reviewed"
          className="approvals-history"
          open={historyOpen}
          onToggle={(event) => setHistoryOpen(event.currentTarget.open)}
        >
          <summary>
            Reviewed <span>{reviewed.length}</span>
          </summary>
          <div className="approvals-grid">
            {visibleHistory.map((item) => (
              <SubmissionCard
                key={item.id}
                item={item}
                reviewed
                busy={busy}
                confirm={confirm}
                onDecide={(target, action) => void decide(target, action)}
                onConfirm={setConfirm}
                onCancel={() => setConfirm(null)}
                onOpen={openPreview}
                onRetry={(target) => void retry(target)}
              />
            ))}
          </div>
          {reviewed.length > visibleHistory.length ? (
            <p className="hint">
              Showing all delivery issues and the latest {visibleHistory.length - failedNotifications} reviewed submissions.
            </p>
          ) : null}
        </details>
      ) : null}

      {preview ? (
        <div className="approval-viewer-back" role="presentation" onClick={() => setPreview(null)}>
          <div
            className="approval-viewer"
            role="dialog"
            aria-modal="true"
            aria-labelledby="approval-viewer-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="approval-viewer-head">
              <div>
                <p className="approval-viewer-meta">
                  {preview.senderName} · {when(preview.submittedAt)}
                </p>
                <h2 id="approval-viewer-title">{preview.fileName}</h2>
              </div>
              <button type="button" className="tool" onClick={() => setPreview(null)} autoFocus>
                Close
              </button>
            </div>
            <div className="approval-viewer-stage">
              <img src={preview.src} alt={`Full slide uploaded by ${preview.senderName}`} />
            </div>
            {preview.caption ? <p className="approval-viewer-caption">{preview.caption}</p> : null}
            <p className="hint">This is the full 16:9 crop that will appear on the lobby screen.</p>
            {preview.status === "pending" ? (
              <DecisionActions
                item={preview}
                busy={busy}
                confirm={confirm}
                onDecide={(target, action) => void decide(target, action)}
                onConfirm={setConfirm}
                onCancel={() => setConfirm(null)}
              />
            ) : (
              <div className="approval-result">
                <span className={preview.status === "approved" ? "approval-status is-approved" : "approval-status is-trashed"}>
                  {preview.status === "approved" ? "Accepted" : "Trashed"}
                </span>
                {preview.status === "approved" ? <span>Added to the deck</span> : null}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </main>
  );
}
