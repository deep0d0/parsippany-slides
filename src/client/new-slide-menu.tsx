import { useEffect, useRef, useState } from "react";
import type { Slide, SlideTemplate, TemplateLibrary, TemplateSlide } from "../shared/types";
import { newId } from "./ids";
import { SlideView } from "./slide-view";
import {
  copyMediaForDeck,
  mediaRefsOf,
  rewriteMediaRefs,
  slideFromTemplate,
} from "./template-utils";

const BLANK: Slide = { id: "blank-preview", hidden: false, background: null, boxes: [] };

function previewSlide(style: TemplateSlide): Slide {
  return {
    id: `preview-${style.id}`,
    hidden: false,
    background: style.background,
    backgroundColor: style.backgroundColor,
    backgroundTint: style.backgroundTint,
    boxes: style.boxes,
  };
}

export function NewSlideMenu({
  fileId,
  onInsert,
}: {
  fileId: string;
  onInsert: (slide: Slide) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState<TemplateLibrary | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    setError(null);
    fetch("/api/templates")
      .then(async (response) => {
        const data = (await response.json().catch(() => null)) as
          | (TemplateLibrary & { error?: string })
          | null;
        if (!response.ok || !data) throw new Error(data?.error || "Could not load templates.");
        if (live) setLibrary({ defaultTemplateId: data.defaultTemplateId, templates: data.templates });
      })
      .catch((caught) => {
        if (live) setError(caught instanceof Error ? caught.message : "Could not load templates.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      const root = rootRef.current;
      if (root && document.activeElement instanceof Node && root.contains(document.activeElement)) {
        root.querySelector<HTMLElement>("[aria-expanded='true']")?.focus();
      }
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const addBlank = () => {
    onInsert({ id: newId("s"), hidden: false, background: null, boxes: [] });
    setOpen(false);
  };

  const addStyle = async (template: SlideTemplate, style: TemplateSlide) => {
    setBusy(style.id);
    setError(null);
    try {
      let design = style;
      const refs = mediaRefsOf(style);
      if (refs.length > 0) {
        const map = await copyMediaForDeck(fileId, refs);
        design = rewriteMediaRefs(style, map);
      }
      onInsert(slideFromTemplate(design));
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not add that slide style.");
    } finally {
      setBusy(null);
    }
  };

  const templates = library?.templates ?? [];
  const defaultTemplate =
    templates.find((template) => template.id === library?.defaultTemplateId) ?? null;
  const sections = defaultTemplate ? [defaultTemplate] : templates;

  return (
    <div className="new-slide-wrap" ref={rootRef}>
      <button
        type="button"
        className="tool is-primary new-slide-trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        New slide
        <span className="new-slide-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div className="new-slide-menu" role="menu" aria-label="Choose a slide style">
          <button
            type="button"
            role="menuitem"
            className="new-slide-item"
            disabled={Boolean(busy)}
            onClick={addBlank}
          >
            <span className="new-slide-thumb">
              <SlideView slide={BLANK} />
            </span>
            <span className="new-slide-item-text">
              <strong>Blank slide</strong>
              <span>No background or boxes</span>
            </span>
          </button>

          {loading ? <p className="new-slide-note">Loading templates…</p> : null}
          {error && !library ? <p className="new-slide-error">{error}</p> : null}

          {!loading && library && templates.length === 0 ? (
            <p className="new-slide-note">
              No slide templates yet. Import a PowerPoint template to add slide styles here.
            </p>
          ) : null}

          {sections.map((template) => (
            <section key={template.id} className="new-slide-section">
              <p className="new-slide-section-head">
                {defaultTemplate ? `Default template · ${template.name}` : template.name}
              </p>
              {template.slides.map((style) => (
                <button
                  key={style.id}
                  type="button"
                  role="menuitem"
                  className="new-slide-item"
                  disabled={Boolean(busy)}
                  onClick={() => void addStyle(template, style)}
                >
                  <span className="new-slide-thumb">
                    <SlideView slide={previewSlide(style)} />
                  </span>
                  <span className="new-slide-item-text">
                    <strong>{style.name}</strong>
                    <span>
                      {busy === style.id
                        ? "Adding…"
                        : defaultTemplate
                          ? `${style.boxes.length} ${style.boxes.length === 1 ? "object" : "objects"}`
                          : template.name}
                    </span>
                  </span>
                </button>
              ))}
            </section>
          ))}

          {library && templates.length > 0 && !defaultTemplate ? (
            <p className="new-slide-note">Set a default template to show only its styles here.</p>
          ) : null}
          {error && library ? <p className="new-slide-error">{error}</p> : null}
          <a className="new-slide-manage" href="/templates" target="_blank" rel="noreferrer">
            Manage templates
          </a>
        </div>
      ) : null}
    </div>
  );
}
