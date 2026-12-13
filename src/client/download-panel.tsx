import { useEffect, useState } from "react";
import type { Slide } from "../shared/types";
import { downloadSlides } from "./export-slides";

export function DownloadPanel({
  slides,
  title,
  onClose,
}: {
  slides: Slide[];
  title: string;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<{ done: number; total: number } | null>(null);
  const [note, setNote] = useState("");
  const [warning, setWarning] = useState("");
  const [error, setError] = useState("");
  const shown = slides.filter((slide) => !slide.hidden);
  const hidden = slides.length - shown.length;
  const working = busy !== null;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !working) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, working]);

  const start = async (includeHidden: boolean) => {
    const chosen = includeHidden ? slides : shown;
    if (!chosen.length || busy) return;
    setError("");
    setNote("");
    setWarning("");
    setBusy({ done: 0, total: chosen.length });
    try {
      const result = await downloadSlides(chosen, title, (done, total) => setBusy({ done, total }));
      setNote(`Downloaded ${chosen.length} ${chosen.length === 1 ? "slide" : "slides"}.`);
      if (result.missing > 0) {
        setWarning(
          `${result.missing} image${result.missing === 1 ? "" : "s"} could not be loaded. Check the artwork on those slides.`,
        );
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not make the slide images.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      className="sheet-back"
      role="presentation"
      onClick={() => {
        if (!working) onClose();
      }}
    >
      <div
        className="sheet download-sheet"
        role="dialog"
        aria-labelledby="download-title"
        aria-busy={working}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <div>
            <h2 id="download-title">Download slides</h2>
            <p className="hint">Each slide becomes a PNG image. They arrive in one ZIP file.</p>
          </div>
          <button type="button" className="tool" disabled={working} onClick={onClose}>
            Close
          </button>
        </div>

        <p className="download-count">
          <b>{shown.length}</b> shown {shown.length === 1 ? "slide" : "slides"}
          {hidden > 0 ? ` · ${hidden} hidden` : ""}
        </p>

        {error ? <p className="sheet-error">{error}</p> : null}
        {note ? <p className="sheet-note">{note}</p> : null}
        {warning ? <p className="download-warning">{warning}</p> : null}
        {busy ? (
          <>
            <p className="download-progress" role="status">
              {busy.done >= busy.total ? "Packing the ZIP file…" : `Making slide ${busy.done + 1} of ${busy.total}…`}
            </p>
            <div className="download-bar" aria-hidden="true">
              <span style={{ width: `${Math.round((busy.done / busy.total) * 100)}%` }} />
            </div>
          </>
        ) : null}

        <div className="place-actions">
          <button
            type="button"
            className="fill-button"
            autoFocus
            disabled={working || shown.length === 0}
            onClick={() => void start(false)}
          >
            Download {shown.length} shown {shown.length === 1 ? "slide" : "slides"}
          </button>
          <button
            type="button"
            className="tool place-secondary"
            disabled={working || hidden === 0}
            onClick={() => void start(true)}
          >
            {hidden === 0 ? "No hidden slides" : `Download all ${slides.length} slides, with ${hidden} hidden`}
          </button>
        </div>
      </div>
    </div>
  );
}
