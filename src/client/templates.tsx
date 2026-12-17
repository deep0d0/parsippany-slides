import { useEffect, useRef, useState } from "react";
import { applyBoxPatch } from "../shared/reduce";
import {
  MAX_BOXES_PER_SLIDE,
  MAX_MEDIA_BYTES,
  SLIDE_BACKGROUND,
  SLIDE_POINTS,
  isImageBox,
  isShapeBox,
  isSvgBox,
  type BoxPatch,
  type ImageFit,
  type ShapeKind,
  type Slide,
  type SlideTemplate,
  type TemplateLibrary,
  type TemplateSlide,
  type TextBox,
} from "../shared/types";
import { alignFrames, distributeFrames, type AlignEdge, type AlignTarget, type DistributeAxis } from "./align";
import { ContextMenu, type MenuItem } from "./context-menu";
import { fitBox, type FitMode } from "./fit-text";
import { FormatBar, ShapeControls } from "./format-bar";
import { useFonts } from "./fonts";
import { duplicateBoxes, imageBox, nativeImageFrame, newId, shapeBox, textBox } from "./ids";
import { LayersPanel } from "./layers";
import {
  expandSelectionWithGroups,
  selectionAfterClick,
  selectionAfterRange,
} from "./selection";
import { copyBytes, saveTemplateImage } from "./media";
import { importPptx } from "./pptx";
import { SlideView } from "./slide-view";
import {
  createTemplate,
  deleteTemplate,
  duplicateTemplateStyle,
  fetchTemplates,
  setDefaultTemplate,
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

function snapshot(template: { name: string; slidePoints?: number; slides: TemplateSlide[] }): string {
  return JSON.stringify({
    name: template.name,
    slidePoints: template.slidePoints ?? null,
    slides: template.slides,
  });
}

function importedStyleName(slide: Slide, index: number, used: Set<string>): string {
  const line = slide.boxes
    .map((box) => (box.kind === "image" || box.kind === "shape" ? "" : box.text.trim()))
    .find(Boolean);
  const base = line?.split("\n")[0].replace(/\s+/g, " ").trim().slice(0, 60) || `Style ${index + 1}`;
  let name = base;
  let counter = 2;
  while (used.has(name.toLowerCase())) {
    name = `${base} ${counter}`.slice(0, 60);
    counter += 1;
  }
  used.add(name.toLowerCase());
  return name;
}

function when(value: number): string {
  const delta = Date.now() - value;
  if (delta < 60_000) return "Just now";
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)} min ago`;
  const date = new Date(value);
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function TemplatesPage() {
  const { families, uploaded: uploadedFonts, library: fontLibrary } = useFonts();
  const [data, setData] = useState<TemplateLibrary | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | null>(null);
  const [draft, setDraft] = useState<SlideTemplate | null>(null);
  const [savedShape, setSavedShape] = useState("");
  const [selectedStyleId, setSelectedStyleId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ boxId: string; x: number; y: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirmTemplateDelete, setConfirmTemplateDelete] = useState(false);
  const pptxPickerRef = useRef<HTMLInputElement>(null);
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const bgPickerRef = useRef<HTMLInputElement>(null);

  const dirty = Boolean(draft && snapshot(draft) !== savedShape);
  const templates = data?.templates ?? [];
  const activeStyle = draft
    ? (draft.slides.find((style) => style.id === selectedStyleId) ?? draft.slides[0] ?? null)
    : null;
  const activeIndex = activeStyle && draft ? draft.slides.findIndex((style) => style.id === activeStyle.id) : -1;
  const primaryId = selectedIds[selectedIds.length - 1] ?? null;
  const activeBox = activeStyle?.boxes.find((box) => box.id === primaryId) ?? null;

  function editTemplate(template: SlideTemplate) {
    setSelectedTemplateId(template.id);
    setDraft(structuredClone(template));
    setSavedShape(snapshot(template));
    setSelectedStyleId(template.slides[0]?.id ?? null);
    setSelectedIds([]);
    setEditingId(null);
    setMenu(null);
    setConfirmTemplateDelete(false);
    setError("");
    setNotice("");
  }

  function clearTemplate() {
    setSelectedTemplateId(null);
    setDraft(null);
    setSavedShape("");
    setSelectedStyleId(null);
    setSelectedIds([]);
    setEditingId(null);
    setMenu(null);
    setConfirmTemplateDelete(false);
  }

  useEffect(() => {
    document.title = "Templates · Slides";
    let live = true;
    fetchTemplates()
      .then((library) => {
        if (!live) return;
        setData(library);
        const preferred =
          library.templates.find((template) => template.id === library.defaultTemplateId) ??
          library.templates[0];
        if (preferred) editTemplate(preferred);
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

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const editStyleById = (styleId: string | undefined, mutate: (style: TemplateSlide) => void) => {
    if (!styleId) return;
    setDraft((current) => {
      if (!current) return current;
      return {
        ...current,
        slides: current.slides.map((style) => {
          if (style.id !== styleId) return style;
          const next = structuredClone(style);
          mutate(next);
          return next;
        }),
      };
    });
    setNotice("");
  };

  const editStyle = (mutate: (style: TemplateSlide) => void) => {
    editStyleById(activeStyle?.id, mutate);
  };

  const selectBox = (boxId: string, shift = false) => {
    if (!boxId) {
      setSelectedIds([]);
      setEditingId(null);
      return;
    }
    const boxes = activeStyle?.boxes ?? [];
    setSelectedIds((current) => selectionAfterClick(boxes, current, boxId, shift));
    if (!shift && boxId !== editingId) setEditingId(null);
  };

  const selectRange = (boxIds: string[]) => {
    if (!boxIds.length) return;
    setSelectedIds(selectionAfterRange(activeStyle?.boxes ?? [], boxIds));
    setEditingId(null);
  };

  const patchBoxes = (patch: BoxPatch) => {
    const ids = selectedIds;
    if (!ids.length) return;
    editStyle((style) => {
      for (const box of style.boxes) {
        if (!ids.includes(box.id) || box.locked) continue;
        applyBoxPatch(box, patch);
      }
    });
  };

  const patchImage = (patch: BoxPatch) => {
    if (!activeBox || !isImageBox(activeBox) || activeBox.locked) return;
    const boxId = activeBox.id;
    editStyle((style) => {
      const box = style.boxes.find((item) => item.id === boxId);
      if (box && !box.locked) applyBoxPatch(box, patch);
    });
  };

  const patchShape = (patch: BoxPatch) => {
    const ids = selectedIds;
    if (!ids.length) return;
    editStyle((style) => {
      for (const box of style.boxes) {
        if (!ids.includes(box.id) || !isShapeBox(box) || box.locked) continue;
        applyBoxPatch(box, patch);
      }
    });
  };

  const deleteSelected = () => {
    if (!selectedIds.length) return;
    const ids = selectedIds;
    editStyle((style) => {
      style.boxes = style.boxes.filter((box) => !(ids.includes(box.id) && !box.locked));
    });
    setSelectedIds([]);
    setEditingId(null);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.isContentEditable ||
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (event.key === "Escape") {
        setSelectedIds([]);
        setEditingId(null);
        setMenu(null);
      }
      if ((event.key === "Backspace" || event.key === "Delete") && !typing && selectedIds.length) {
        event.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const align = (edge: AlignEdge, target: AlignTarget) => {
    if (!activeStyle) return;
    const chosen = activeStyle.boxes.filter(
      (box) => selectedIds.includes(box.id) && !box.locked && !box.positionLocked,
    );
    const frames = alignFrames(chosen, target, edge);
    editStyle((style) => {
      for (const frame of frames) {
        const box = style.boxes.find((item) => item.id === frame.id);
        if (box) applyBoxPatch(box, { x: frame.x, y: frame.y });
      }
    });
  };

  const distribute = (axis: DistributeAxis, target: AlignTarget) => {
    if (!activeStyle) return;
    const chosen = activeStyle.boxes.filter(
      (box) => selectedIds.includes(box.id) && !box.locked && !box.positionLocked,
    );
    const frames = distributeFrames(chosen, target, axis);
    editStyle((style) => {
      for (const frame of frames) {
        const box = style.boxes.find((item) => item.id === frame.id);
        if (box) applyBoxPatch(box, { x: frame.x, y: frame.y });
      }
    });
  };

  const fit = async (mode: FitMode) => {
    if (!activeStyle) return;
    const stage = document.querySelector(".canvas .slide");
    if (!stage) return;
    const size = { w: stage.clientWidth, h: stage.clientHeight };
    const chosen = activeStyle.boxes.filter(
      (box) => selectedIds.includes(box.id) && !box.locked && !box.positionLocked,
    );
    const patches: Array<{ boxId: string; patch: BoxPatch }> = [];
    for (const box of chosen) {
      const patch = await fitBox(box, size, mode);
      if (patch) patches.push({ boxId: box.id, patch });
    }
    if (!patches.length) return;
    editStyle((style) => {
      for (const item of patches) {
        const box = style.boxes.find((candidate) => candidate.id === item.boxId);
        if (box) applyBoxPatch(box, item.patch);
      }
    });
  };

  const applyImageFit = (fitMode: ImageFit) => {
    editStyle((style) => {
      for (const box of style.boxes) {
        if (!selectedIds.includes(box.id) || !isImageBox(box) || box.locked || box.positionLocked) continue;
        const frame = fitMode === "cover" ? { x: 0, y: 0, w: 1, h: 1 } : nativeImageFrame(box.aspect ?? 16 / 9);
        applyBoxPatch(box, { fit: fitMode, ...frame });
      }
    });
  };

  const reorderBoxes = (boxId: string, toIndex: number) => {
    editStyle((style) => {
      const from = style.boxes.findIndex((box) => box.id === boxId);
      if (from === -1) return;
      const moving = style.boxes[from];
      if (moving.locked) return;
      style.boxes.splice(from, 1);
      const to = Math.max(0, Math.min(style.boxes.length, toIndex));
      style.boxes.splice(to, 0, moving);
    });
  };

  const chooseTemplate = (template: SlideTemplate) => {
    if (template.id === selectedTemplateId) return;
    if (dirty && !window.confirm("Discard unsaved changes to this template?")) return;
    editTemplate(template);
  };

  const saveTemplate = async () => {
    if (!draft) return;
    setBusy("Saving template");
    setError("");
    setNotice("");
    try {
      const updated = await updateTemplate(draft.id, {
        name: draft.name,
        slidePoints: draft.slidePoints,
        slides: draft.slides,
      });
      setDraft(structuredClone(updated));
      setSavedShape(snapshot(updated));
      setSelectedStyleId((current) =>
        updated.slides.some((style) => style.id === current) ? current : (updated.slides[0]?.id ?? null),
      );
      setData((current) =>
        current
          ? {
              ...current,
              templates: current.templates.map((item) => (item.id === updated.id ? updated : item)),
            }
          : current,
      );
      setNotice("Template saved.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save that template.");
    } finally {
      setBusy(null);
    }
  };

  const makeDefault = async () => {
    if (!draft) return;
    setBusy("Setting default template");
    setError("");
    setNotice("");
    try {
      const library = await setDefaultTemplate(draft.id);
      setData(library);
      setNotice(`“${draft.name}” is now the default template.`);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not change the default template.");
    } finally {
      setBusy(null);
    }
  };

  const removeTemplate = async () => {
    if (!draft) return;
    setBusy("Deleting template");
    setError("");
    setNotice("");
    try {
      await deleteTemplate(draft.id);
      const library = await fetchTemplates();
      setData(library);
      const next =
        library.templates.find((template) => template.id === library.defaultTemplateId) ??
        library.templates[0];
      if (next) {
        editTemplate(next);
        setNotice("Template deleted. Its images were removed.");
      } else {
        clearTemplate();
        setNotice("Template deleted.");
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete that template.");
    } finally {
      setBusy(null);
    }
  };

  const addNewTemplate = async () => {
    if (dirty && !window.confirm("Discard unsaved changes to this template?")) return;
    setBusy("Creating template");
    setError("");
    setNotice("");
    try {
      const created = await createTemplate({ name: "New template" });
      let library = await fetchTemplates();
      if (library.defaultTemplateId === null) {
        library = await setDefaultTemplate(created.id);
      }
      setData(library);
      editTemplate(created);
      setNotice("New template created. Add styles and press Save template.");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not create a template.");
    } finally {
      setBusy(null);
    }
  };

  const importPowerPoint = async (file: File) => {
    if (dirty && !window.confirm("Discard unsaved changes to this template?")) {
      if (pptxPickerRef.current) pptxPickerRef.current.value = "";
      return;
    }
    let createdId: string | null = null;
    setBusy("Reading PowerPoint");
    setError("");
    setNotice("");
    try {
      const imported = await importPptx(file, fontLibrary);
      const tooLarge = imported.media.find((item) => item.bytes.byteLength > MAX_MEDIA_BYTES);
      if (tooLarge) {
        throw new Error(
          `${tooLarge.name} is larger than the ${MAX_MEDIA_BYTES / 1_000_000} MB image limit.`,
        );
      }
      setBusy("Saving the template");
      const created = await createTemplate({
        name: imported.title,
        slidePoints: imported.slidePoints,
      });
      createdId = created.id;
      for (const item of imported.media) {
        const response = await fetch(`/api/templates/${created.id}/media/${item.name}`, {
          method: "PUT",
          headers: { "Content-Type": item.mime },
          body: copyBytes(item.bytes),
        });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { error?: string } | null;
          throw new Error(body?.error || `Could not save ${item.name}.`);
        }
      }
      const used = new Set<string>();
      const slides: TemplateSlide[] = imported.slides.map((slide, index) => {
        const style: TemplateSlide = {
          id: slide.id,
          name: importedStyleName(slide, index, used),
          background: slide.background ? `/api/media/${created.id}/${slide.background}` : null,
          boxes: slide.boxes.map((box) => {
            if (box.kind !== "image" || !box.src?.startsWith("/api/media/pending/")) return box;
            const name = box.src.slice("/api/media/pending/".length);
            return { ...box, src: `/api/media/${created.id}/${name}` };
          }),
        };
        if (slide.backgroundColor) style.backgroundColor = slide.backgroundColor;
        if (slide.backgroundTint) style.backgroundTint = slide.backgroundTint;
        return style;
      });
      const saved = await updateTemplate(created.id, {
        name: created.name,
        slidePoints: imported.slidePoints,
        slides,
      });
      let library = await fetchTemplates();
      if (library.defaultTemplateId === null) {
        library = await setDefaultTemplate(saved.id);
      }
      setData(library);
      editTemplate(saved);
      setNotice(
        `Imported ${slides.length} slide ${slides.length === 1 ? "style" : "styles"} from ${file.name}.`,
      );
    } catch (caught) {
      if (createdId) {
        await fetch(`/api/templates/${createdId}`, { method: "DELETE" }).catch(() => undefined);
      }
      setError(caught instanceof Error ? caught.message : "Could not import that PowerPoint file.");
    } finally {
      setBusy(null);
      if (pptxPickerRef.current) pptxPickerRef.current.value = "";
    }
  };

  const selectStyle = (styleId: string) => {
    setSelectedStyleId(styleId);
    setSelectedIds([]);
    setEditingId(null);
    setMenu(null);
  };

  const addBlankStyle = () => {
    if (!draft) return;
    const style: TemplateSlide = {
      id: newId("ts"),
      name: `Style ${draft.slides.length + 1}`,
      background: null,
      boxes: [],
    };
    setDraft({ ...draft, slides: [...draft.slides, style] });
    setSelectedStyleId(style.id);
    setSelectedIds([]);
    setEditingId(null);
    setNotice("");
  };

  const duplicateActiveStyle = () => {
    if (!draft || !activeStyle || draft.slides.length >= MAX_STYLES) return;
    const copy = duplicateTemplateStyle(activeStyle);
    const index = draft.slides.findIndex((style) => style.id === activeStyle.id);
    const slides = [...draft.slides];
    slides.splice(index + 1, 0, copy);
    setDraft({ ...draft, slides });
    setSelectedStyleId(copy.id);
    setSelectedIds([]);
    setEditingId(null);
    setNotice("");
  };

  const removeActiveStyle = () => {
    if (!draft || !activeStyle || draft.slides.length <= 1) return;
    const index = draft.slides.findIndex((style) => style.id === activeStyle.id);
    const neighbor = draft.slides[index + 1] ?? draft.slides[index - 1];
    setDraft({ ...draft, slides: draft.slides.filter((style) => style.id !== activeStyle.id) });
    setSelectedStyleId(neighbor?.id ?? null);
    setSelectedIds([]);
    setEditingId(null);
    setNotice("");
  };

  const addText = () => {
    if (!activeStyle) return;
    if (activeStyle.boxes.length >= MAX_BOXES_PER_SLIDE) {
      setError(`A slide style can have at most ${MAX_BOXES_PER_SLIDE} objects.`);
      return;
    }
    setError("");
    const created = textBox();
    editStyle((style) => {
      style.boxes.push(created);
    });
    setSelectedIds([created.id]);
    setEditingId(created.id);
  };

  const addShape = (shape: ShapeKind, cornerRadius: number) => {
    if (!activeStyle) return;
    if (activeStyle.boxes.length >= MAX_BOXES_PER_SLIDE) {
      setError(`A slide style can have at most ${MAX_BOXES_PER_SLIDE} objects.`);
      return;
    }
    setError("");
    const created = shapeBox(shape, cornerRadius);
    editStyle((style) => {
      style.boxes.push(created);
    });
    setSelectedIds([created.id]);
    setEditingId(null);
  };

  const addCopies = (copies: TextBox[]) => {
    if (!activeStyle || !copies.length) return;
    if (activeStyle.boxes.length + copies.length > MAX_BOXES_PER_SLIDE) return;
    const styleId = activeStyle.id;
    editStyleById(styleId, (style) => {
      style.boxes.push(...copies);
    });
    setSelectedIds(copies.map((box) => box.id));
    setEditingId(null);
  };

  const copyBoxes = (sources: TextBox[]) => {
    const chosen = sources.filter((item) => !item.locked);
    if (!chosen.length) return;
    addCopies(duplicateBoxes(chosen));
  };

  const groupSelected = (sources: TextBox[]) => {
    const chosen = sources.filter((item) => !item.locked);
    if (chosen.length < 2) return;
    const groupId = newId("g");
    const ids = new Set(chosen.map((item) => item.id));
    editStyle((style) => {
      for (const box of style.boxes) {
        if (ids.has(box.id) && !box.locked) box.groupId = groupId;
      }
    });
  };

  const ungroupSelected = (sources: TextBox[]) => {
    const ids = new Set(sources.filter((item) => item.groupId && !item.locked).map((item) => item.id));
    if (!ids.size) return;
    editStyle((style) => {
      for (const box of style.boxes) {
        if (ids.has(box.id) && !box.locked) delete box.groupId;
      }
    });
  };

  const addImage = async (file: File) => {
    if (!draft || !activeStyle) return;
    if (activeStyle.boxes.length >= MAX_BOXES_PER_SLIDE) {
      setError(`A slide style can have at most ${MAX_BOXES_PER_SLIDE} objects.`);
      if (imagePickerRef.current) imagePickerRef.current.value = "";
      return;
    }
    const styleId = activeStyle.id;
    setBusy("Saving the image");
    setError("");
    setNotice("");
    try {
      const saved = await saveTemplateImage(draft.id, file);
      const created = imageBox(saved.src, saved.aspect, "cover");
      editStyleById(styleId, (style) => {
        style.boxes.push(created);
      });
      setSelectedIds([created.id]);
      setEditingId(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save that image.");
    } finally {
      setBusy(null);
      if (imagePickerRef.current) imagePickerRef.current.value = "";
    }
  };

  const addBackgroundImage = async (file: File) => {
    if (!draft || !activeStyle) return;
    const styleId = activeStyle.id;
    setBusy("Saving the background");
    setError("");
    setNotice("");
    try {
      const saved = await saveTemplateImage(draft.id, file);
      editStyleById(styleId, (style) => {
        style.background = saved.src;
        delete style.backgroundTint;
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save that image.");
    } finally {
      setBusy(null);
      if (bgPickerRef.current) bgPickerRef.current.value = "";
    }
  };

  const togglePositionLock = () => {
    if (!activeBox) return;
    const ids = selectedIds;
    editStyle((style) => {
      const chosen = style.boxes.filter((box) => ids.includes(box.id) && !box.locked);
      const allLocked = chosen.length > 0 && chosen.every((box) => box.positionLocked);
      for (const box of chosen) {
        if (allLocked) delete box.positionLocked;
        else box.positionLocked = true;
      }
    });
  };

  const toggleLock = () => {
    if (!activeBox) return;
    const ids = selectedIds;
    editStyle((style) => {
      const chosen = style.boxes.filter((box) => ids.includes(box.id));
      const allLocked = chosen.length > 0 && chosen.every((box) => box.locked);
      for (const box of chosen) {
        if (allLocked) {
          delete box.locked;
        } else {
          box.locked = true;
          delete box.positionLocked;
        }
      }
    });
  };

  const menuItems = (): MenuItem[] => {
    if (!menu || !activeStyle) return [];
    const target = activeStyle.boxes.find((item) => item.id === menu.boxId) ?? activeBox;
    const ids = target
      ? selectedIds.includes(target.id)
        ? expandSelectionWithGroups(activeStyle.boxes, selectedIds, target.id)
        : expandSelectionWithGroups(activeStyle.boxes, [target.id], target.id)
      : [];
    const chosen = activeStyle.boxes.filter((item) => ids.includes(item.id));
    const anyLocked = chosen.some((item) => item.locked);
    const groupIds = new Set(
      chosen.map((item) => item.groupId).filter((value): value is string => Boolean(value)),
    );
    const allSameGroup =
      chosen.length > 1 && groupIds.size === 1 && chosen.every((item) => Boolean(item.groupId));
    const hasGroup = groupIds.size > 0;
    const room = MAX_BOXES_PER_SLIDE - activeStyle.boxes.length;
    const items: MenuItem[] = [
      {
        label: "Duplicate",
        disabled: !target || anyLocked || chosen.length > room,
        onSelect: () => copyBoxes(chosen),
      },
      {
        label: "Group",
        disabled: chosen.length < 2 || anyLocked || allSameGroup,
        onSelect: () => groupSelected(chosen),
      },
    ];
    if (hasGroup) {
      items.push({ label: "Ungroup", disabled: anyLocked, onSelect: () => ungroupSelected(chosen) });
    }
    items.push({
      label: ids.length > 1 ? "Delete boxes" : "Delete",
      danger: true,
      disabled: ids.length === 0 || anyLocked,
      onSelect: deleteSelected,
    });
    return items;
  };

  if (loading) {
    return (
      <div className="design-page">
        <header className="topbar">
          <div className="brand">
            <span className="brand-name">Slides</span>
            <h1>Templates</h1>
          </div>
        </header>
        <main className="waiting">Loading templates</main>
      </div>
    );
  }

  return (
    <div className="design-page">
      <header className="topbar">
        <div className="brand">
          <span className="brand-name">Slides</span>
          <h1>Templates</h1>
        </div>
        <nav className="top-links">
          <a href="/">Editor</a>
          <a href="/fonts">Fonts</a>
          <a href="/play" target="_blank" rel="noreferrer">
            Play
          </a>
        </nav>
      </header>

      <input
        ref={pptxPickerRef}
        className="sr"
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void importPowerPoint(file);
        }}
      />
      <input
        ref={imagePickerRef}
        className="sr"
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,.svg"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void addImage(file);
        }}
      />
      <input
        ref={bgPickerRef}
        className="sr"
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,.png,.jpg,.jpeg,.webp,.gif,.svg"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void addBackgroundImage(file);
        }}
      />

      <div className="templates-layout">
        <aside className="templates-side" aria-label="Templates">
          <div className="side-head">
            <h2>Templates</h2>
            <span className="layers-count">{templates.length}</span>
          </div>
          <div className="side-actions">
            <button
              type="button"
              className="fill-button"
              disabled={Boolean(busy)}
              onClick={() => pptxPickerRef.current?.click()}
            >
              Import PowerPoint…
            </button>
            <button
              type="button"
              className="tool side-new"
              disabled={Boolean(busy)}
              onClick={() => void addNewTemplate()}
            >
              New template
            </button>
          </div>
          <ul className="template-list">
            {templates.map((template) => {
              const shown = draft && draft.id === template.id ? draft : template;
              const active = template.id === selectedTemplateId;
              return (
                <li key={template.id}>
                  <button
                    type="button"
                    className={active ? "template-item is-selected" : "template-item"}
                    onClick={() => chooseTemplate(template)}
                  >
                    <span className="template-thumb">
                      {shown.slides[0] ? <SlideView slide={previewSlide(shown.slides[0])} /> : null}
                    </span>
                    <span className="template-item-text">
                      <strong>{shown.name}</strong>
                      <span>
                        {shown.slides.length} {shown.slides.length === 1 ? "style" : "styles"} ·{" "}
                        {when(template.updatedAt)}
                      </span>
                      {template.id === data?.defaultTemplateId ? (
                        <span className="template-default">Default template</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {templates.length === 0 && !loading ? (
            <p className="hint side-empty">
              Import a PowerPoint to create your first template. Each slide becomes a reusable
              slide style.
            </p>
          ) : null}
        </aside>

        <main className="templates-main">
          {!draft || !activeStyle ? (
            <div className="templates-empty">
              <h2>Slide templates</h2>
              <p className="hint">
                Import a PowerPoint file to create a template. Each slide in the file becomes a
                reusable slide style. Set a template as the default to choose its styles in the
                editor's New slide menu.
              </p>
              <button
                type="button"
                className="fill-button"
                disabled={Boolean(busy)}
                onClick={() => pptxPickerRef.current?.click()}
              >
                Import PowerPoint…
              </button>
              {error ? <p className="sheet-error">{error}</p> : null}
              {notice ? <p className="sheet-note">{notice}</p> : null}
              {busy ? <p className="sheet-note">{busy}…</p> : null}
            </div>
          ) : (
            <>
              <div className="template-header">
                <div className="template-title-box">
                  <input
                    className="template-name-input"
                    value={draft.name}
                    aria-label="Template name"
                    onChange={(event) => {
                      const name = event.currentTarget.value;
                      setDraft((current) => (current ? { ...current, name } : current));
                      setNotice("");
                    }}
                  />
                  <p className="hint">
                    {draft.slides.length} {draft.slides.length === 1 ? "slide style" : "slide styles"} ·{" "}
                    {dirty ? "Unsaved changes" : "Saved"}
                  </p>
                </div>
                <div className="template-actions">
                  {data?.defaultTemplateId === draft.id ? (
                    <span className="template-default-pill">Default template</span>
                  ) : (
                    <button
                      type="button"
                      className="tool template-tool"
                      disabled={Boolean(busy)}
                      onClick={() => void makeDefault()}
                    >
                      Make default
                    </button>
                  )}
                  <button
                    type="button"
                    className="fill-button template-save"
                    disabled={Boolean(busy) || !dirty}
                    onClick={() => void saveTemplate()}
                  >
                    {busy === "Saving template" ? "Saving…" : "Save template"}
                  </button>
                  {confirmTemplateDelete ? (
                    <div className="inline-confirm">
                      <span>Delete this template and its images?</span>
                      <button
                        type="button"
                        className="tool is-danger"
                        disabled={Boolean(busy)}
                        onClick={() => void removeTemplate()}
                      >
                        Delete
                      </button>
                      <button
                        type="button"
                        className="tool"
                        onClick={() => setConfirmTemplateDelete(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="tool template-tool is-danger-text"
                      disabled={Boolean(busy)}
                      onClick={() => setConfirmTemplateDelete(true)}
                    >
                      Delete template
                    </button>
                  )}
                </div>
              </div>

              {error ? <p className="sheet-error template-message">{error}</p> : null}
              {notice ? <p className="sheet-note template-message">{notice}</p> : null}
              {busy &&
              busy !== "Saving template" &&
              busy !== "Deleting template" &&
              busy !== "Setting default template" ? (
                <p className="sheet-note template-message">{busy}…</p>
              ) : null}

              <div className="style-bar">
                <div className="style-strip" role="tablist" aria-label="Slide styles">
                  {draft.slides.map((style, index) => (
                    <button
                      key={style.id}
                      type="button"
                      role="tab"
                      aria-selected={style.id === activeStyle.id}
                      className={style.id === activeStyle.id ? "style-chip is-selected" : "style-chip"}
                      onClick={() => selectStyle(style.id)}
                    >
                      <span className="style-chip-thumb">
                        <SlideView slide={previewSlide(style)} />
                      </span>
                      <span className="style-chip-name">
                        {index + 1}. {style.name}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="style-actions">
                  <button
                    type="button"
                    className="tool"
                    disabled={draft.slides.length >= MAX_STYLES}
                    onClick={addBlankStyle}
                  >
                    Add style
                  </button>
                  <button
                    type="button"
                    className="tool"
                    disabled={draft.slides.length >= MAX_STYLES}
                    onClick={duplicateActiveStyle}
                  >
                    Duplicate
                  </button>
                  <button
                    type="button"
                    className="tool is-danger-text"
                    disabled={draft.slides.length <= 1}
                    onClick={() => {
                      if (window.confirm(`Delete the style "${activeStyle.name}"?`)) removeActiveStyle();
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>

              <FormatBar
                box={activeBox}
                slidePoints={draft.slidePoints ?? SLIDE_POINTS}
                selectionCount={selectedIds.length}
                fonts={families}
                uploadedFonts={uploadedFonts}
                newSlideControl={null}
                onAddBox={addText}
                onAddImage={() => imagePickerRef.current?.click()}
                onAddShape={addShape}
                onPatch={patchBoxes}
                onShapePatch={patchShape}
                onAlign={align}
                onDistribute={distribute}
                onFit={(mode) => void fit(mode)}
                onImageFit={applyImageFit}
              />

              <div className="template-workspace">
                <main className="canvas">
                  <div className="stage-wrap">
                    <SlideView
                      slide={previewSlide(activeStyle)}
                      editable
                      selectedIds={selectedIds}
                      editingId={editingId}
                      onSelect={selectBox}
                      onEdit={setEditingId}
                      onText={(boxId, text) => {
                        editStyle((style) => {
                          const box = style.boxes.find((item) => item.id === boxId);
                          if (box && !box.locked && box.kind !== "image" && box.kind !== "shape") {
                            box.text = text.slice(0, 800);
                          }
                        });
                      }}
                      onFrames={(updates) => {
                        editStyle((style) => {
                          for (const update of updates) {
                            const box = style.boxes.find((item) => item.id === update.boxId);
                            if (!box || box.locked || box.positionLocked) continue;
                            applyBoxPatch(box, update.patch);
                          }
                        });
                      }}
                      onDuplicate={addCopies}
                      canDuplicate={(count) =>
                        activeStyle.boxes.length + count <= MAX_BOXES_PER_SLIDE
                      }
                      onContextMenu={(boxId, x, y) => {
                        if (!boxId) return;
                        setSelectedIds((current) =>
                          current.includes(boxId)
                            ? expandSelectionWithGroups(activeStyle.boxes, current, boxId)
                            : expandSelectionWithGroups(activeStyle.boxes, [boxId], boxId),
                        );
                        if (boxId !== editingId) setEditingId(null);
                        setMenu({ boxId, x, y });
                      }}
                    />
                  </div>
                </main>

                <aside className="inspector" aria-label="Slide style">
                  <p className="inspector-kicker">Slide style {activeIndex + 1}</p>
                  <label className="field">
                    <span>Style name</span>
                    <input
                      value={activeStyle.name}
                      onChange={(event) => {
                        const name = event.currentTarget.value.slice(0, 60);
                        editStyle((style) => {
                          style.name = name;
                        });
                      }}
                    />
                  </label>

                  <div className="design-controls">
                    <div className="image-controls-head">
                      <h3>Background</h3>
                      <span className="hint">{activeStyle.background ? "Image" : "Color"}</span>
                    </div>
                    <div className="background-controls">
                      <label className="background-color-field">
                        <span>Color</span>
                        <input
                          type="color"
                          aria-label="Background color"
                          value={activeStyle.backgroundColor ?? SLIDE_BACKGROUND}
                          onChange={(event) => {
                            const color = event.currentTarget.value;
                            editStyle((style) => {
                              style.backgroundColor = color;
                            });
                          }}
                        />
                        <code>{activeStyle.backgroundColor ?? SLIDE_BACKGROUND}</code>
                      </label>
                      <div className="design-controls-actions">
                        <button
                          type="button"
                          className="tool background-tool"
                          disabled={Boolean(busy)}
                          onClick={() => bgPickerRef.current?.click()}
                        >
                          Background image…
                        </button>
                        <button
                          type="button"
                          className="tool background-tool"
                          disabled={!activeStyle.background}
                          onClick={() =>
                            editStyle((style) => {
                              style.background = null;
                              delete style.backgroundTint;
                            })
                          }
                        >
                          Remove image
                        </button>
                      </div>
                    </div>
                  </div>

                  <LayersPanel
                    boxes={activeStyle.boxes}
                    selectedIds={selectedIds}
                    onSelect={selectBox}
                    onSelectRange={selectRange}
                    onReorder={reorderBoxes}
                  />

                  {activeBox ? (
                    <div className="template-object">
                      <div className="object-lock">
                        <button
                          type="button"
                          className={activeBox.positionLocked ? "tool is-on" : "tool"}
                          disabled={Boolean(activeBox.locked)}
                          onClick={togglePositionLock}
                        >
                          {activeBox.positionLocked ? "Unlock position" : "Lock position"}
                        </button>
                        <button
                          type="button"
                          className={activeBox.locked ? "tool is-on" : "tool"}
                          onClick={toggleLock}
                        >
                          {activeBox.locked ? "Unlock object" : "Lock object"}
                        </button>
                        <button
                          type="button"
                          className="tool is-danger-text"
                          disabled={Boolean(activeBox.locked)}
                          onClick={deleteSelected}
                        >
                          Delete object
                        </button>
                      </div>
                      <p className="hint">
                        {activeBox.locked
                          ? "Locked text boxes keep their template text when this style is applied."
                          : activeBox.kind === "image"
                            ? "Images stay as designed when this style is applied."
                            : activeBox.kind === "shape"
                              ? "Shapes stay as designed when this style is applied."
                              : "Unlocked text boxes take the slide's text when this style is applied."}
                      </p>
                    </div>
                  ) : null}

                  {activeBox && !isImageBox(activeBox) && !isShapeBox(activeBox) ? (
                    <label className="field">
                      <span>Selected line</span>
                      <textarea
                        value={activeBox.text}
                        disabled={Boolean(activeBox.locked)}
                        onChange={(event) => {
                          const text = event.currentTarget.value;
                          const boxId = activeBox.id;
                          editStyle((style) => {
                            const box = style.boxes.find((item) => item.id === boxId);
                            if (box && !box.locked && box.kind !== "image" && box.kind !== "shape") {
                              box.text = text;
                            }
                          });
                        }}
                      />
                    </label>
                  ) : null}

                  {activeBox && isShapeBox(activeBox) ? (
                    <ShapeControls
                      box={activeBox}
                      locked={Boolean(activeBox.locked)}
                      slidePoints={draft.slidePoints}
                      onPatch={patchShape}
                    />
                  ) : null}

                  {activeBox && isImageBox(activeBox) ? (
                    <div className="image-controls">
                      <div className="image-controls-head">
                        <h3>Image adjustments</h3>
                        <button
                          type="button"
                          className="link-button"
                          disabled={Boolean(activeBox.locked)}
                          onClick={() =>
                            patchImage({
                              rotation: 0,
                              flipX: false,
                              flipY: false,
                              opacity: 1,
                              cropTop: 0,
                              cropRight: 0,
                              cropBottom: 0,
                              cropLeft: 0,
                            })
                          }
                        >
                          Reset
                        </button>
                      </div>
                      {isSvgBox(activeBox) ? (
                        <div className="image-tint" role="group" aria-label="SVG color">
                          <span>SVG color</span>
                          <button
                            type="button"
                            className={!activeBox.tint ? "tool is-on" : "tool"}
                            aria-pressed={!activeBox.tint}
                            disabled={Boolean(activeBox.locked)}
                            onClick={() => patchImage({ tint: null })}
                          >
                            Original
                          </button>
                          <button
                            type="button"
                            className={activeBox.tint === "white" ? "tool is-on" : "tool"}
                            aria-pressed={activeBox.tint === "white"}
                            disabled={Boolean(activeBox.locked)}
                            onClick={() => patchImage({ tint: "white" })}
                          >
                            White
                          </button>
                          <button
                            type="button"
                            className={activeBox.tint === "black" ? "tool is-on" : "tool"}
                            aria-pressed={activeBox.tint === "black"}
                            disabled={Boolean(activeBox.locked)}
                            onClick={() => patchImage({ tint: "black" })}
                          >
                            Black
                          </button>
                        </div>
                      ) : null}
                      <label className="image-slider">
                        <span>Rotation</span>
                        <input
                          type="range"
                          min={-180}
                          max={180}
                          step={1}
                          disabled={Boolean(activeBox.locked)}
                          value={activeBox.rotation ?? 0}
                          onChange={(event) =>
                            patchImage({ rotation: Number(event.currentTarget.value) })
                          }
                        />
                        <output>{Math.round(activeBox.rotation ?? 0)}°</output>
                      </label>
                      <div className="image-flips">
                        <button
                          type="button"
                          className={activeBox.flipX ? "tool is-on" : "tool"}
                          aria-pressed={Boolean(activeBox.flipX)}
                          disabled={Boolean(activeBox.locked)}
                          onClick={() => patchImage({ flipX: !activeBox.flipX })}
                        >
                          Flip horizontal
                        </button>
                        <button
                          type="button"
                          className={activeBox.flipY ? "tool is-on" : "tool"}
                          aria-pressed={Boolean(activeBox.flipY)}
                          disabled={Boolean(activeBox.locked)}
                          onClick={() => patchImage({ flipY: !activeBox.flipY })}
                        >
                          Flip vertical
                        </button>
                      </div>
                      <label className="image-slider">
                        <span>Opacity</span>
                        <input
                          type="range"
                          min={0}
                          max={100}
                          step={1}
                          disabled={Boolean(activeBox.locked)}
                          value={Math.round((activeBox.opacity ?? 1) * 100)}
                          onChange={(event) =>
                            patchImage({ opacity: Number(event.currentTarget.value) / 100 })
                          }
                        />
                        <output>{Math.round((activeBox.opacity ?? 1) * 100)}%</output>
                      </label>
                      <fieldset className="crop-grid">
                        <legend>Crop (%)</legend>
                        {([["Top", "cropTop"], ["Right", "cropRight"], ["Bottom", "cropBottom"], ["Left", "cropLeft"]] as const).map(
                          ([label, key]) => (
                            <label key={key}>
                              <span>{label}</span>
                              <input
                                type="number"
                                min={0}
                                max={45}
                                step={1}
                                disabled={Boolean(activeBox.locked)}
                                value={Math.round((activeBox[key] ?? 0) * 100)}
                                onChange={(event) => {
                                  const percent = Number(event.currentTarget.value);
                                  if (Number.isFinite(percent)) {
                                    patchImage({
                                      [key]: Math.max(0, Math.min(45, percent)) / 100,
                                    } as BoxPatch);
                                  }
                                }}
                              />
                              <span>%</span>
                            </label>
                          ),
                        )}
                      </fieldset>
                      <p className="hint">Crop trims from each edge of the source image.</p>
                    </div>
                  ) : null}

                  <p className="hint">
                    Fix the design here, then press <strong>Save template</strong>. Double-click text
                    to edit it on the slide. Locked text stays fixed when a style is applied.
                  </p>
                </aside>
              </div>
            </>
          )}
        </main>
      </div>
      {menu ? (
        <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(null)} />
      ) : null}
    </div>
  );
}
