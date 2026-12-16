import { useEffect, useState } from "react";
import type { Slide, SlideTemplate, TemplateLibrary, TemplateSlide } from "../shared/types";
import { SlideView } from "./slide-view";
import {
  applyTemplateStyle,
  copyMediaForDeck,
  copyMediaForTemplate,
  createTemplate,
  fetchTemplates,
  mediaRefsOf,
  rewriteMediaRefs,
  setDefaultTemplate,
  templateStyleFromSlide,
  updateTemplate,
} from "./template-utils";

const MAX_STYLES = 60;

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

export function ApplyStylePanel({
  fileId,
  slide,
  onApply,
  onClose,
}: {
  fileId: string;
  slide: Slide;
  onApply: (next: Slide) => void;
  onClose: () => void;
}) {
  const [library, setLibrary] = useState<TemplateLibrary | null>(null);
  const [loading, setLoading] = useState(true);
  const [choice, setChoice] = useState<{ templateId: string; styleId: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetchTemplates()
      .then((data) => {
        if (!live) return;
        setLibrary(data);
        const preferred =
          data.templates.find((template) => template.id === data.defaultTemplateId) ??
          data.templates[0];
        const style = preferred?.slides[0];
        if (preferred && style) setChoice({ templateId: preferred.id, styleId: style.id });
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
  }, []);

  const templates = library?.templates ?? [];
  const chosenTemplate =
    templates.find((template) => template.id === choice?.templateId) ?? null;
  const chosenStyle = chosenTemplate?.slides.find((style) => style.id === choice?.styleId) ?? null;

  const apply = async () => {
    if (!chosenStyle) return;
    setBusy(true);
    setError("");
    try {
      const refs = mediaRefsOf(chosenStyle);
      const map = refs.length ? await copyMediaForDeck(fileId, refs) : {};
      const design = rewriteMediaRefs(chosenStyle, map);
      onApply(applyTemplateStyle(slide, design));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not apply that style.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sheet-back" role="presentation" onClick={onClose}>
      <div
        className="sheet design-sheet"
        role="dialog"
        aria-labelledby="apply-style-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <div>
            <h2 id="apply-style-title">Apply template style</h2>
            <p className="hint">
              Overwrite this slide's design. Other slides and archived decks stay as they are.
            </p>
          </div>
          <button type="button" className="tool" onClick={onClose}>
            Close
          </button>
        </div>

        {error ? <p className="sheet-error">{error}</p> : null}
        {loading ? <p className="hint">Loading templates…</p> : null}

        {!loading && templates.length === 0 ? (
          <div className="design-empty">
            <p className="hint">No templates yet.</p>
            <a className="fill-button design-link-button" href="/templates" target="_blank" rel="noreferrer">
              Open templates
            </a>
          </div>
        ) : null}

        {templates.length > 0 ? (
          <div className="design-picker">
            <div className="design-list">
              {templates.map((template: SlideTemplate) => (
                <section key={template.id} className="design-group">
                  <p className="design-group-head">
                    {template.name}
                    {template.id === library?.defaultTemplateId ? (
                      <span className="flag">Default</span>
                    ) : null}
                  </p>
                  <div className="design-grid">
                    {template.slides.map((style) => {
                      const picked =
                        choice?.templateId === template.id && choice?.styleId === style.id;
                      return (
                        <button
                          key={style.id}
                          type="button"
                          className={picked ? "design-option is-selected" : "design-option"}
                          onClick={() => setChoice({ templateId: template.id, styleId: style.id })}
                        >
                          <span className="design-option-thumb">
                            <SlideView slide={previewSlide(style)} />
                          </span>
                          <span className="design-option-name">{style.name}</span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>

            <div className="design-preview">
              {chosenStyle && chosenTemplate ? (
                <>
                  <div className="design-stage">
                    <SlideView slide={previewSlide(chosenStyle)} />
                  </div>
                  <p className="design-picked">
                    <strong>{chosenStyle.name}</strong>
                    <span>{chosenTemplate.name}</span>
                  </p>
                  <p className="hint">
                    The background and boxes are replaced. Unlocked text boxes take the text from
                    this slide. Locked template text stays fixed. Hidden, sponsor, and timing stay
                    the same.
                  </p>
                  <button
                    type="button"
                    className="fill-button"
                    disabled={busy}
                    onClick={() => void apply()}
                  >
                    {busy ? "Applying…" : "Apply design"}
                  </button>
                </>
              ) : (
                <p className="hint">Choose a slide style to preview it.</p>
              )}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function SaveStylePanel({
  fileId,
  slide,
  deckTitle,
  slidePoints,
  onSaved,
  onClose,
}: {
  fileId: string;
  slide: Slide;
  deckTitle: string;
  slidePoints?: number;
  onSaved: (message: string) => void;
  onClose: () => void;
}) {
  const [library, setLibrary] = useState<TemplateLibrary | null>(null);
  const [loading, setLoading] = useState(true);
  const [target, setTarget] = useState("new");
  const [newTemplateName, setNewTemplateName] = useState(deckTitle);
  const [styleName, setStyleName] = useState(() => {
    const first = slide.boxes.find(
      (box) => box.kind !== "image" && !box.locked && box.text.trim(),
    );
    const label = first?.text.replace(/\s+/g, " ").trim().slice(0, 60) ?? "";
    return label || "New slide style";
  });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fetchTemplates()
      .then((data) => {
        if (!live) return;
        setLibrary(data);
        const preferred =
          data.templates.find((template) => template.id === data.defaultTemplateId) ??
          data.templates[0];
        if (preferred) setTarget(preferred.id);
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
  }, []);

  const templates = library?.templates ?? [];
  const selectedTemplate =
    target === "new" ? null : templates.find((template) => template.id === target) ?? null;
  const targetFull = Boolean(selectedTemplate && selectedTemplate.slides.length >= MAX_STYLES);

  const save = async () => {
    if (!library) return;
    setBusy(true);
    setError("");
    let createdId: string | null = null;
    try {
      const cleanStyle = styleName.replace(/\s+/g, " ").trim().slice(0, 60) || "Slide style";
      const existing =
        target === "new"
          ? null
          : templates.find((template) => template.id === target) ?? null;
      if (target !== "new" && !existing) throw new Error("Choose a template to save into.");
      if (existing && existing.slides.length >= MAX_STYLES) {
        throw new Error(
          `This template already has ${MAX_STYLES} slide styles. Choose another template or create a new one.`,
        );
      }

      let templateId: string;
      let templateName: string;
      let baseSlides: TemplateSlide[] = [];
      let points = slidePoints;
      if (target === "new") {
        const name = newTemplateName.replace(/\s+/g, " ").trim().slice(0, 80) || "Untitled template";
        const created = await createTemplate({ name, slidePoints });
        createdId = created.id;
        templateId = created.id;
        templateName = created.name;
      } else if (existing) {
        templateId = existing.id;
        templateName = existing.name;
        baseSlides = existing.slides;
        points = existing.slidePoints ?? slidePoints;
      } else {
        throw new Error("Choose a template to save into.");
      }

      const refs = mediaRefsOf(slide);
      const map = refs.length ? await copyMediaForTemplate(templateId, refs) : {};
      const design = rewriteMediaRefs(slide, map);
      const style = templateStyleFromSlide(design, cleanStyle);
      const updated = await updateTemplate(templateId, {
        name: templateName,
        slidePoints: points,
        slides: [...baseSlides, style],
      });
      if (createdId && library.defaultTemplateId === null) {
        await setDefaultTemplate(templateId);
      }
      onSaved(`Saved “${style.name}” to ${updated.name}.`);
    } catch (caught) {
      if (createdId) {
        await fetch(`/api/templates/${createdId}`, { method: "DELETE" }).catch(() => undefined);
      }
      setError(caught instanceof Error ? caught.message : "Could not save that slide style.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sheet-back" role="presentation" onClick={onClose}>
      <div
        className="sheet save-style-sheet"
        role="dialog"
        aria-labelledby="save-style-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-head">
          <div>
            <h2 id="save-style-title">Save slide as template style</h2>
            <p className="hint">
              Saves this slide's background, boxes, fonts, and images as a reusable style. Other
              decks do not change.
            </p>
          </div>
          <button type="button" className="tool" onClick={onClose}>
            Close
          </button>
        </div>

        {error ? <p className="sheet-error">{error}</p> : null}
        {loading ? <p className="hint">Loading templates…</p> : null}

        {!loading ? (
          <div className="save-style-form">
            <label className="field">
              <span>Template</span>
              <select value={target} onChange={(event) => setTarget(event.currentTarget.value)}>
                <option value="new">New template…</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.name}
                    {template.id === library?.defaultTemplateId ? " (Default)" : ""}
                  </option>
                ))}
              </select>
            </label>
            {target === "new" ? (
              <label className="field">
                <span>New template name</span>
                <input
                  value={newTemplateName}
                  onChange={(event) => setNewTemplateName(event.currentTarget.value)}
                  placeholder="Template name"
                />
              </label>
            ) : null}
            <label className="field">
              <span>Style name</span>
              <input
                value={styleName}
                onChange={(event) => setStyleName(event.currentTarget.value)}
                placeholder="Slide style name"
              />
            </label>
            {targetFull ? (
              <p className="sheet-error">
                This template already has {MAX_STYLES} slide styles. Choose another template or
                create a new one.
              </p>
            ) : (
              <p className="hint">
                {target === "new"
                  ? library?.defaultTemplateId === null
                    ? "This will also become the default template because none is set."
                    : "The template is added to the template library."
                  : "A new style is added to this template. Existing slides keep their current design."}
              </p>
            )}
            <div className="sheet-actions">
              <button type="button" className="tool" onClick={onClose}>
                Cancel
              </button>
              <button
                type="button"
                className="fill-button"
                disabled={busy || !library || targetFull}
                onClick={() => void save()}
              >
                {busy ? "Saving…" : "Save style"}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
