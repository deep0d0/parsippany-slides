import { useEffect, useRef, useState } from "react";
import { FONT_FAMILIES, MAX_FONT_BYTES, variableWeightRange } from "../shared/types";
import {
  deleteFontFile,
  familyFromFilename,
  refreshUserFontStyles,
  uploadFontFile,
  useFonts,
} from "./fonts";

export function FontsPage() {
  const { library, uploaded, reload } = useFonts();
  const [file, setFile] = useState<File | null>(null);
  const [family, setFamily] = useState("");
  const [style, setStyle] = useState<"normal" | "italic">("normal");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const pickerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = "Fonts · Slides";
  }, []);

  const upload = async () => {
    setError("");
    setNotice("");
    if (!file) {
      setError("Choose a font file first.");
      return;
    }
    if (file.size > MAX_FONT_BYTES) {
      setError(`That font file is too large. The limit is ${MAX_FONT_BYTES / 1_000_000} MB.`);
      return;
    }
    if (!family.trim()) {
      setError("Enter the font family name.");
      return;
    }
    setBusy("Uploading the font");
    try {
      const added = await uploadFontFile(file, family.trim(), style);
      await reload();
      refreshUserFontStyles();
      setNotice(`Uploaded “${added.family}” (${added.style}).`);
      setFile(null);
      setFamily("");
      setStyle("normal");
      if (pickerRef.current) pickerRef.current.value = "";
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not upload that font.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (id: string) => {
    setError("");
    setNotice("");
    setBusy("Deleting the font");
    try {
      await deleteFontFile(id);
      await reload();
      refreshUserFontStyles();
      setConfirmId(null);
      setNotice("Font deleted.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete that font.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="design-page">
      <header className="topbar">
        <div className="brand">
          <span className="brand-name">Slides</span>
          <h1>Fonts</h1>
        </div>
        <nav className="top-links">
          <a href="/">Editor</a>
          <a href="/templates">Templates</a>
        </nav>
      </header>

      <main className="fonts-scroll">
        <div className="fonts-page">
          <div className="fonts-intro">
            <h2>Fonts</h2>
            <p className="hint">
              Upload fonts for slide templates and decks. Uploaded fonts load in the editor, the
              lobby screen, and PNG downloads. To keep a font from a PowerPoint, use the same
              family name here as in PowerPoint.
            </p>
          </div>

          {error ? <p className="sheet-error font-message">{error}</p> : null}
          {notice ? <p className="sheet-note font-message">{notice}</p> : null}
          {busy ? <p className="sheet-note font-message">{busy}…</p> : null}

          <section className="font-card">
            <h3>Upload a font</h3>
            <div className="font-upload-row">
              <label className="field font-file-field">
                <span>Font file</span>
                <input
                  ref={pickerRef}
                  type="file"
                  accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2"
                  onChange={(event) => {
                    const picked = event.currentTarget.files?.[0] ?? null;
                    setFile(picked);
                    if (picked) {
                      setFamily(familyFromFilename(picked.name));
                      setError("");
                      setNotice("");
                    }
                  }}
                />
              </label>
              <label className="field font-family-field">
                <span>Family name</span>
                <input
                  value={family}
                  onChange={(event) => setFamily(event.currentTarget.value)}
                  placeholder="e.g. My Display Font"
                />
              </label>
              <label className="field font-style-field">
                <span>Style</span>
                <select
                  value={style}
                  onChange={(event) => setStyle(event.currentTarget.value === "italic" ? "italic" : "normal")}
                >
                  <option value="normal">Normal</option>
                  <option value="italic">Italic</option>
                </select>
              </label>
              <button
                type="button"
                className="fill-button font-upload-button"
                disabled={Boolean(busy) || !file}
                onClick={() => void upload()}
              >
                {busy === "Uploading the font" ? "Uploading…" : "Upload font"}
              </button>
            </div>
            <p className="hint">
              Supports .ttf, .otf, .woff, and .woff2 files up to {MAX_FONT_BYTES / 1_000_000} MB.
              Use one file per family and style. Variable fonts are detected automatically, and one
              upload covers their full weight range.
            </p>
          </section>

          <section className="font-section">
            <div className="font-section-head">
              <h3>Uploaded fonts</h3>
              <span className="layers-count">{uploaded.length}</span>
            </div>
            {uploaded.length === 0 ? (
              <p className="font-empty hint">
                No uploaded fonts yet. Upload a font above to use it in the editor and templates.
              </p>
            ) : (
              <ul className="font-list">
                {uploaded.map((font) => {
                  const range = variableWeightRange(font);
                  const style = {
                    fontFamily: `"${font.family}", Arial, sans-serif`,
                    fontStyle: font.style,
                  } as const;
                  return (
                  <li key={font.id} className="font-row">
                    {range ? (
                      <div className="font-preview is-variable" style={style}>
                        <span style={{ fontWeight: range[0] }}>Aa</span>
                        <span style={{ fontWeight: Math.round((range[0] + range[1]) / 2) }}>Aa</span>
                        <span style={{ fontWeight: range[1] }}>Aa</span>
                        <span className="font-sample" style={{ fontWeight: 400 }}>
                          The quick brown fox 123
                        </span>
                      </div>
                    ) : (
                      <div className="font-preview" style={style}>
                        The quick brown fox 123
                      </div>
                    )}
                    <div className="font-row-meta">
                      <strong>{font.family}</strong>
                      <span>
                        {range
                          ? `Variable ${range[0]}–${range[1]}${font.italicAxis ? " + italic" : ""} · ${font.style}`
                          : font.style}{" "}
                        · .{font.file.split(".").pop()} · {formatSize(font.size)} ·{" "}
                        {when(font.uploadedAt)}
                      </span>
                    </div>
                    <div className="font-row-actions">
                      {confirmId === font.id ? (
                        <div className="font-confirm">
                          <span>Delete this font?</span>
                          <button
                            type="button"
                            className="tool is-danger"
                            disabled={Boolean(busy)}
                            onClick={() => void remove(font.id)}
                          >
                            Delete
                          </button>
                          <button type="button" className="tool" onClick={() => setConfirmId(null)}>
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="tool is-danger-text"
                          disabled={Boolean(busy)}
                          onClick={() => setConfirmId(font.id)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="font-section">
            <div className="font-section-head">
              <h3>Built-in fonts</h3>
              <span className="layers-count">{library.builtIn.length || FONT_FAMILIES.length}</span>
            </div>
            <ul className="font-list">
              {(library.builtIn.length ? library.builtIn : [...FONT_FAMILIES]).map((name) => (
                <li key={name} className="font-row is-builtin">
                  <div
                    className="font-preview"
                    style={{ fontFamily: `"${name}", Arial, sans-serif` }}
                  >
                    The quick brown fox 123
                  </div>
                  <div className="font-row-meta">
                    <strong>{name}</strong>
                    <span>Built in</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function when(value: number): string {
  const date = new Date(value);
  const today = new Date();
  if (date.toDateString() === today.toDateString()) {
    return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}
