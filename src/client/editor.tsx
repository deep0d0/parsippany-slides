import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ATTENDANCE_BACKGROUND,
  ATTENDANCE_KIND,
  attendanceLayout,
  attendanceValues,
} from "../shared/attendance";
import {
  DEFAULT_ADVANCE_SECONDS,
  MAX_ADVANCE_SECONDS,
  MAX_BOXES_PER_SLIDE,
  MIN_ADVANCE_SECONDS,
  isImageBox,
  isShapeBox,
  isSvgBox,
  isSponsorSlide,
  slideLabel,
  visibleSlides,
  type BoxPatch,
  type ImageFit,
  type ShapeKind,
  type Slide,
  type TextBox,
} from "../shared/types";
import { alignFrames, distributeFrames, type AlignEdge, type AlignTarget, type DistributeAxis } from "./align";
import { AttendancePanel } from "./attendance-panel";
import { makeQrFile, readAttendanceImage } from "./attendance";
import { ApplyStylePanel, SaveStylePanel } from "./design-panels";
import { fitBox, type FitMode } from "./fit-text";
import { ContextMenu, type MenuItem } from "./context-menu";
import { FileMenu } from "./file-menu";
import { FormatBar, ShapeControls } from "./format-bar";
import { useFonts } from "./fonts";
import { useDeckHistory } from "./history";
import { LayersPanel } from "./layers";
import { duplicateBoxes, duplicateSlide, imageBox, newId, nativeImageFrame, shapeBox, textBox } from "./ids";
import { saveImage } from "./media";
import { NewSlideMenu } from "./new-slide-menu";
import { expandSelectionWithGroups, selectionAfterClick, selectionAfterRange } from "./selection";
import { SlideView } from "./slide-view";
import { TelegramPanel } from "./telegram-panel";
import { TidyPanel } from "./tidy-panel";
import { useRoom, type ConnectionStatus } from "./use-room";

type OpenMenu =
  | { kind: "slide"; slideId: string; x: number; y: number }
  | { kind: "box"; boxId: string; x: number; y: number };

export function Editor() {
  const { state, status, send: publish } = useRoom("edit");
  const { send, apply: applySlides, undo, redo, canUndo, canRedo } = useDeckHistory(state, publish);
  const [selectedSlideId, setSelectedSlideId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [historyEpoch, setHistoryEpoch] = useState(0);
  const [pendingImage, setPendingImage] = useState<{ src: string; aspect: number } | null>(null);
  const [imageBusy, setImageBusy] = useState<string | null>(null);
  const [imageError, setImageError] = useState<string | null>(null);
  const [attendanceBusy, setAttendanceBusy] = useState<string | null>(null);
  const [attendanceNote, setAttendanceNote] = useState<string | null>(null);
  const [attendanceError, setAttendanceError] = useState<string | null>(null);
  const [tidyOpen, setTidyOpen] = useState(false);
  const [telegramOpen, setTelegramOpen] = useState(false);
  const [designMode, setDesignMode] = useState<"apply" | "save" | null>(null);
  const [designToast, setDesignToast] = useState<string | null>(null);
  const { families: fontFamilies, uploaded: uploadedFonts } = useFonts();
  const lineField = useRef<HTMLTextAreaElement>(null);
  const imagePickerRef = useRef<HTMLInputElement>(null);
  const attendancePickerRef = useRef<HTMLInputElement>(null);
  const attendanceHandler = useRef<(file: File) => void>(() => {});
  const openFileId = useRef<string | null>(null);
  const clipboard = useRef<TextBox[]>([]);
  const railRef = useRef<HTMLElement>(null);
  const suppressSlideClick = useRef(false);
  const [slideDrag, setSlideDrag] = useState<{
    id: string;
    slot: number;
    vertical: boolean;
    marker: { top?: number; left?: number; width: number; height: number };
  } | null>(null);
  const slide = state
    ? (state.deck.slides.find((item) => item.id === selectedSlideId) ?? state.deck.slides[0])
    : undefined;
  const primaryId = selectedIds[selectedIds.length - 1] ?? null;
  const box = slide?.boxes.find((item) => item.id === primaryId) ?? null;
  const selectedImage = box ? isImageBox(box) : false;
  const selectedShape = box ? isShapeBox(box) : false;
  const attendanceSlide = slide?.kind === ATTENDANCE_KIND;
  const sponsorTagged = slide ? isSponsorSlide(slide) : false;

  useEffect(() => {
    document.title = state ? state.deck.title : "Slides";
    void document.fonts.load('16px "Visby CF Heavy"');
    void document.fonts.load('16px "Visby CF Extra Bold"');
  }, [state]);

  useEffect(() => {
    if (!designToast) return;
    const timer = window.setTimeout(() => setDesignToast(null), 5000);
    return () => window.clearTimeout(timer);
  }, [designToast]);

  useEffect(() => {
    const field = lineField.current;
    if (!field) return;
    if (!box || isImageBox(box) || isShapeBox(box)) {
      field.value = "";
      delete field.dataset.box;
      return;
    }
    const fromHistory = historyEpoch !== Number(field.dataset.epoch ?? 0);
    if (document.activeElement === field && field.dataset.box === box.id && !fromHistory) return;
    field.value = box.text;
    field.dataset.box = box.id;
    field.dataset.epoch = String(historyEpoch);
  }, [box, historyEpoch, slide?.id]);

  useEffect(() => {
    if (!state) return;
    if (openFileId.current !== state.fileId) {
      openFileId.current = state.fileId;
      const current = visibleSlides(state.deck)[state.index] ?? state.deck.slides[0];
      setSelectedSlideId(current?.id ?? null);
      setSelectedIds([]);
      setEditingId(null);
      clipboard.current = [];
      return;
    }
    if (!selectedSlideId) {
      const current = visibleSlides(state.deck)[state.index];
      setSelectedSlideId(current?.id ?? state.deck.slides[0]?.id ?? null);
      return;
    }
    if (state.deck.slides.some((item) => item.id === selectedSlideId)) return;
    setSelectedSlideId(state.deck.slides[0]?.id ?? null);
    setSelectedIds([]);
    setEditingId(null);
  }, [selectedSlideId, state]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing =
        target?.isContentEditable ||
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (event.key === "Escape") {
        setEditingId(null);
        setSelectedIds([]);
        setMenu(null);
        setPendingImage(null);
        setImageError(null);
        setDesignMode(null);
      }
      if ((event.key === "Backspace" || event.key === "Delete") && !typing && selectedIds.length && slide) {
        event.preventDefault();
        const removable = slide.boxes.filter((item) => selectedIds.includes(item.id) && !item.locked);
        if (!removable.length) return;
        for (const item of removable) send({ type: "deleteBox", slideId: slide.id, boxId: item.id });
        setSelectedIds((current) => current.filter((id) => !removable.some((item) => item.id === id)));
        setEditingId(null);
      }
      const accel = (event.metaKey || event.ctrlKey) && !event.altKey;
      if (!typing && accel && event.code === "KeyC" && slide) {
        const chosen = slide.boxes.filter((item) => selectedIds.includes(item.id));
        if (chosen.length) {
          event.preventDefault();
          clipboard.current = structuredClone(chosen);
        }
      }
      if (!typing && accel && event.code === "KeyV" && slide && clipboard.current.length) {
        event.preventDefault();
        const pasted = duplicateBoxes(
          clipboard.current,
          event.shiftKey ? undefined : { x: 0.03, y: 0.03 },
        );
        const room = Math.max(0, MAX_BOXES_PER_SLIDE - slide.boxes.length);
        if (!pasted.length || pasted.length > room) return;
        for (const item of pasted) send({ type: "addBox", slideId: slide.id, box: item });
        setSelectedIds(pasted.map((item) => item.id));
        setEditingId(null);
      }
      if ((event.metaKey || event.ctrlKey) && !event.altKey && (event.code === "KeyZ" || event.code === "KeyY")) {
        event.preventDefault();
        const applied = event.code === "KeyY" || event.shiftKey ? redo() : undo();
        if (!applied) return;
        setEditingId(null);
        setHistoryEpoch((epoch) => epoch + 1);
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "d" && slide && slide.kind !== ATTENDANCE_KIND) {
        event.preventDefault();
        const created = duplicateSlide(slide);
        send({ type: "insertSlide", afterId: slide.id, slide: created });
        setSelectedSlideId(created.id);
        setSelectedIds([]);
        setEditingId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [redo, selectedIds, send, slide, undo]);

  useEffect(() => {
    if (!attendanceSlide) return;
    const onPaste = (event: ClipboardEvent) => {
      const item = Array.from(event.clipboardData?.items ?? []).find((entry) =>
        entry.type.startsWith("image/"),
      );
      const file = item?.getAsFile();
      if (!file) return;
      event.preventDefault();
      attendanceHandler.current(file);
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [attendanceSlide]);

  if (!state || !slide) {
    return (
      <main className="editor">
        <p className="waiting">Opening the deck</p>
      </main>
    );
  }
  const screen = visibleSlides(state.hold && state.heldDeck ? state.heldDeck : state.deck);
  const screenIndex = state.hold && state.heldDeck ? state.heldIndex : state.index;
  const onScreenId = screen[screenIndex]?.id;
  const visibleIndex = slide ? visibleSlides(state.deck).findIndex((item) => item.id === slide.id) : -1;
  const selectBox = (boxId: string, shift = false) => {
    if (!boxId) {
      setSelectedIds([]);
      setEditingId(null);
      return;
    }
    setSelectedIds((current) => selectionAfterClick(slide.boxes, current, boxId, shift));
    if (!shift && boxId !== editingId) setEditingId(null);
  };
  const selectRange = (boxIds: string[]) => {
    if (!boxIds.length) return;
    setSelectedIds(selectionAfterRange(slide.boxes, boxIds));
    setEditingId(null);
  };
  const patchBox = (patch: BoxPatch) => {
    for (const item of slide.boxes) {
      if (!selectedIds.includes(item.id) || item.locked) continue;
      send({ type: "updateBox", slideId: slide.id, boxId: item.id, patch });
    }
  };
  const patchImage = (patch: BoxPatch) => {
    if (!box || !isImageBox(box) || box.locked) return;
    send({ type: "updateBox", slideId: slide.id, boxId: box.id, patch });
  };
  const patchShape = (patch: BoxPatch) => {
    for (const item of slide.boxes) {
      if (!selectedIds.includes(item.id) || !isShapeBox(item) || item.locked) continue;
      send({ type: "updateBox", slideId: slide.id, boxId: item.id, patch });
    }
  };
  const addShape = (shape: ShapeKind, cornerRadius: number) => {
    const created = shapeBox(shape, cornerRadius);
    send({ type: "addBox", slideId: slide.id, box: created });
    setSelectedIds([created.id]);
    setEditingId(null);
  };
  const align = (edge: AlignEdge, target: AlignTarget) => {
    const chosen = slide.boxes.filter(
      (item) => selectedIds.includes(item.id) && !item.locked && !item.positionLocked,
    );
    for (const frame of alignFrames(chosen, target, edge)) {
      send({ type: "updateBox", slideId: slide.id, boxId: frame.id, patch: { x: frame.x, y: frame.y } });
    }
  };
  const distribute = (axis: DistributeAxis, target: AlignTarget) => {
    const chosen = slide.boxes.filter(
      (item) => selectedIds.includes(item.id) && !item.locked && !item.positionLocked,
    );
    for (const frame of distributeFrames(chosen, target, axis)) {
      send({ type: "updateBox", slideId: slide.id, boxId: frame.id, patch: { x: frame.x, y: frame.y } });
    }
  };
  const fit = async (mode: FitMode) => {
    const stage = document.querySelector(".canvas .slide");
    if (!stage) return;
    const size = { w: stage.clientWidth, h: stage.clientHeight };
    const chosen = slide.boxes.filter(
      (item) => selectedIds.includes(item.id) && !item.locked && !item.positionLocked,
    );
    const patches: Array<{ boxId: string; patch: BoxPatch }> = [];
    for (const item of chosen) {
      const patch = await fitBox(item, size, mode);
      if (patch) patches.push({ boxId: item.id, patch });
    }
    for (const item of patches) send({ type: "updateBox", slideId: slide.id, boxId: item.boxId, patch: item.patch });
  };
  const removeSlide = (slideId: string) => {
    const source = state.deck.slides.find((item) => item.id === slideId);
    if (!source || source.kind === ATTENDANCE_KIND || state.deck.slides.length <= 1) return;
    const index = state.deck.slides.findIndex((item) => item.id === slideId);
    const neighbor = state.deck.slides[index + 1] ?? state.deck.slides[index - 1];
    send({ type: "deleteSlide", slideId });
    setSelectedSlideId(neighbor?.id ?? null);
    setSelectedIds([]);
    setEditingId(null);
  };
  const copySlide = (slideId: string) => {
    const source = state.deck.slides.find((item) => item.id === slideId);
    if (!source || source.kind === ATTENDANCE_KIND) return;
    const created = duplicateSlide(source);
    send({ type: "insertSlide", afterId: source.id, slide: created });
    setSelectedSlideId(created.id);
    setSelectedIds([]);
    setEditingId(null);
  };
  const addCopiedBoxes = (copies: TextBox[]) => {
    if (!copies.length) return;
    if (slide.boxes.length + copies.length > MAX_BOXES_PER_SLIDE) return;
    for (const item of copies) send({ type: "addBox", slideId: slide.id, box: item });
    setSelectedIds(copies.map((item) => item.id));
    setEditingId(null);
  };
  const copyBoxes = (sources: TextBox[]) => {
    const chosen = sources.filter((item) => !item.locked);
    if (!chosen.length) return;
    addCopiedBoxes(duplicateBoxes(chosen));
  };
  const placeImage = (fit: ImageFit) => {
    if (!pendingImage) return;
    const created = imageBox(pendingImage.src, pendingImage.aspect, fit);
    send({ type: "addBox", slideId: slide.id, box: created });
    setSelectedIds([created.id]);
    setEditingId(null);
    setPendingImage(null);
  };
  const applyImageFit = (fit: ImageFit) => {
    const chosen = slide.boxes.filter(
      (item) => selectedIds.includes(item.id) && isImageBox(item) && !item.locked && !item.positionLocked,
    );
    for (const item of chosen) {
      const frame = fit === "cover" ? { x: 0, y: 0, w: 1, h: 1 } : nativeImageFrame(item.aspect ?? 16 / 9);
      send({ type: "updateBox", slideId: slide.id, boxId: item.id, patch: { fit, ...frame } });
    }
  };
  const useAsBackground = (source: TextBox) => {
    if (!isImageBox(source) || source.locked) return;
    applySlides(
      state.deck.slides.map((item) =>
        item.id === slide.id
          ? {
              ...item,
              background: source.src,
              backgroundTint: source.tint,
              boxes: item.boxes.filter((candidate) => candidate.id !== source.id),
            }
          : item,
      ),
    );
    setSelectedIds([]);
    setEditingId(null);
  };
  const clearBackground = (slideId: string) => {
    const target = state.deck.slides.find((item) => item.id === slideId);
    if (!target?.background) return;
    applySlides(
      state.deck.slides.map((item) => (item.id === slideId ? { ...item, background: null, backgroundTint: undefined } : item)),
    );
  };
  const pickImage = async (file: File) => {
    setImageBusy("Saving the image");
    setImageError(null);
    try {
      const saved = await saveImage(state.fileId, file);
      setPendingImage(saved);
    } catch (caught) {
      setImageError(caught instanceof Error ? caught.message : "Could not add that image.");
    } finally {
      setImageBusy(null);
      if (imagePickerRef.current) imagePickerRef.current.value = "";
    }
  };
  const processAttendance = async (file: File) => {
    if (!state || !slide || slide.kind !== ATTENDANCE_KIND || attendanceBusy) return;
    setAttendanceError(null);
    setAttendanceNote(null);
    setAttendanceBusy("Reading the QR code");
    try {
      const read = await readAttendanceImage(file, setAttendanceBusy);
      const current = attendanceValues(slide);
      setAttendanceBusy("Saving the QR code");
      const saved = await saveImage(state.fileId, await makeQrFile(read.qrText));
      const boxes = attendanceLayout(saved.src, {
        title: read.title || current.title,
        location: read.location || current.location,
        date: read.date || current.date,
      });
      applySlides(
        state.deck.slides.map((item) =>
          item.id === slide.id
            ? {
                ...item,
                kind: ATTENDANCE_KIND,
                backgroundColor: ATTENDANCE_BACKGROUND,
                boxes,
              }
            : item,
        ),
      );
      setSelectedIds([]);
      setEditingId(null);
      setAttendanceNote(read.warning ?? "QR code and details updated.");
    } catch (caught) {
      setAttendanceError(caught instanceof Error ? caught.message : "Could not read that flyer.");
    } finally {
      setAttendanceBusy(null);
      if (attendancePickerRef.current) attendancePickerRef.current.value = "";
    }
  };
  attendanceHandler.current = processAttendance;
  const menuItems = (): MenuItem[] => {
    if (!menu) return [];
    if (menu.kind === "slide") {
      const target = state.deck.slides.find((item) => item.id === menu.slideId) ?? slide;
      const permanent = target.kind === ATTENDANCE_KIND;
      return [
        { label: "Duplicate", disabled: permanent, onSelect: () => copySlide(target.id) },
        {
          label: target.hidden ? "Enable" : "Disable",
          onSelect: () => send({ type: "visibility", slideId: target.id, hidden: !target.hidden }),
        },
        {
          label: target.background ? "Remove background image" : "No background image",
          disabled: !target.background,
          onSelect: () => clearBackground(target.id),
        },
        {
          label: permanent ? "Attendance slide cannot be deleted" : "Delete",
          danger: true,
          disabled: permanent || state.deck.slides.length <= 1,
          onSelect: () => removeSlide(target.id),
        },
      ];
    }
    const target = slide.boxes.find((item) => item.id === menu.boxId) ?? box;
    const ids = target
      ? selectedIds.includes(target.id)
        ? expandSelectionWithGroups(slide.boxes, selectedIds, target.id)
        : expandSelectionWithGroups(slide.boxes, [target.id], target.id)
      : [];
    const selectedBoxes = slide.boxes.filter((item) => ids.includes(item.id));
    const anyLocked = selectedBoxes.some((item) => item.locked);
    const allLocked = selectedBoxes.length > 0 && selectedBoxes.every((item) => item.locked);
    const allPositionLocked =
      selectedBoxes.length > 0 && selectedBoxes.every((item) => item.positionLocked);
    const anyFrameLocked = anyLocked || selectedBoxes.some((item) => item.positionLocked);
    const groupIds = new Set(
      selectedBoxes.map((item) => item.groupId).filter((value): value is string => Boolean(value)),
    );
    const allSameGroup =
      selectedBoxes.length > 1 &&
      groupIds.size === 1 &&
      selectedBoxes.every((item) => Boolean(item.groupId));
    const hasGroup = groupIds.size > 0;
    const room = MAX_BOXES_PER_SLIDE - slide.boxes.length;
    const image = target && isImageBox(target);
    const groupSelected = () => {
      const chosen = selectedBoxes.filter((item) => !item.locked);
      if (chosen.length < 2) return;
      const groupId = newId("g");
      for (const item of chosen) {
        send({ type: "updateBox", slideId: slide.id, boxId: item.id, patch: { groupId } });
      }
    };
    const ungroupSelected = () => {
      for (const item of selectedBoxes) {
        if (!item.groupId || item.locked) continue;
        send({ type: "updateBox", slideId: slide.id, boxId: item.id, patch: { groupId: null } });
      }
    };
    return [
      {
        label: "Duplicate",
        disabled: !target || anyLocked || selectedBoxes.length > room,
        onSelect: () => copyBoxes(selectedBoxes),
      },
      {
        label: "Group",
        disabled: selectedBoxes.length < 2 || anyLocked || allSameGroup,
        onSelect: groupSelected,
      },
      ...(hasGroup
        ? [{ label: "Ungroup", disabled: anyLocked, onSelect: ungroupSelected }]
        : []),
      {
        label: allPositionLocked ? "Unlock position" : "Lock position",
        disabled: selectedBoxes.length === 0 || anyLocked,
        onSelect: () => {
          const positionLocked = !allPositionLocked;
          for (const item of selectedBoxes) {
            if (item.positionLocked !== positionLocked) {
              send({ type: "updateBox", slideId: slide.id, boxId: item.id, patch: { positionLocked } });
            }
          }
        },
      },
      {
        label: allLocked ? "Unlock object" : "Lock object",
        disabled: selectedBoxes.length === 0,
        onSelect: () => {
          const locked = !allLocked;
          for (const item of selectedBoxes) {
            if (item.locked !== locked) {
              send({ type: "updateBox", slideId: slide.id, boxId: item.id, patch: { locked } });
            }
          }
        },
      },
      ...(image
        ? [
            { label: "Scale to slide", disabled: anyFrameLocked, onSelect: () => applyImageFit("cover") },
            { label: "Keep proportions", disabled: anyFrameLocked, onSelect: () => applyImageFit("contain") },
            { label: "Set as background", disabled: anyLocked, onSelect: () => target && useAsBackground(target) },
          ]
        : []),
      {
        label: ids.length > 1 ? "Delete boxes" : "Delete",
        danger: true,
        disabled: ids.length === 0 || anyLocked,
        onSelect: () => {
          for (const boxId of ids) send({ type: "deleteBox", slideId: slide.id, boxId });
          setSelectedIds([]);
          setEditingId(null);
        },
      },
    ];
  };
  const beginSlideReorder = (
    event: ReactPointerEvent<HTMLButtonElement>,
    item: Slide,
    from: number,
  ) => {
    if (event.button !== 0 || event.pointerType === "touch" || item.kind === ATTENDANCE_KIND) return;
    const rail = railRef.current;
    if (!rail) return;
    const thumb = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const slideCount = state.deck.slides.length;
    const minSlot = state.deck.slides[0]?.kind === ATTENDANCE_KIND ? 1 : 0;
    let lastX = startX;
    let lastY = startY;
    let moved = false;
    let slot = from;
    let frame = 0;

    const isVertical = () => getComputedStyle(rail).flexDirection !== "row";
    const thumbs = () => Array.from(rail.querySelectorAll<HTMLElement>("[data-slide-id]"));

    const updateDrag = () => {
      const items = thumbs();
      if (!items.length) return;
      const vertical = isVertical();
      const railRect = rail.getBoundingClientRect();
      let nextSlot = 0;
      for (const element of items) {
        const rect = element.getBoundingClientRect();
        const mid = vertical ? rect.top + rect.height / 2 : rect.left + rect.width / 2;
        if ((vertical ? lastY : lastX) > mid) nextSlot += 1;
      }
      slot = Math.max(minSlot, Math.min(slideCount, nextSlot));
      const gap = 7;
      let marker: { top?: number; left?: number; width: number; height: number };
      if (vertical) {
        const first = items[0].getBoundingClientRect();
        const last = items[items.length - 1].getBoundingClientRect();
        let y: number;
        if (slot <= 0) y = first.top - gap / 2;
        else if (slot >= items.length) y = last.bottom + gap / 2;
        else {
          y = (items[slot - 1].getBoundingClientRect().bottom + items[slot].getBoundingClientRect().top) / 2;
        }
        marker = {
          top: y - railRect.top + rail.scrollTop - 1.5,
          left: 4,
          width: Math.max(20, rail.clientWidth - 8),
          height: 3,
        };
      } else {
        const first = items[0].getBoundingClientRect();
        const last = items[items.length - 1].getBoundingClientRect();
        let x: number;
        if (slot <= 0) x = first.left - gap / 2;
        else if (slot >= items.length) x = last.right + gap / 2;
        else {
          x = (items[slot - 1].getBoundingClientRect().right + items[slot].getBoundingClientRect().left) / 2;
        }
        marker = {
          left: x - railRect.left + rail.scrollLeft - 1.5,
          top: first.top - railRect.top + rail.scrollTop,
          width: 3,
          height: first.height,
        };
      }
      setSlideDrag({ id: item.id, slot, vertical, marker });
    };

    const autoScroll = () => {
      if (!moved) return;
      const rect = rail.getBoundingClientRect();
      const edge = 42;
      const vertical = isVertical();
      if (vertical) {
        let delta = 0;
        if (lastY < rect.top + edge) delta = -Math.ceil((rect.top + edge - lastY) / 3);
        else if (lastY > rect.bottom - edge) delta = Math.ceil((lastY - (rect.bottom - edge)) / 3);
        if (delta) {
          const before = rail.scrollTop;
          rail.scrollTop += delta;
          if (rail.scrollTop !== before) updateDrag();
        }
      } else {
        let delta = 0;
        if (lastX < rect.left + edge) delta = -Math.ceil((rect.left + edge - lastX) / 3);
        else if (lastX > rect.right - edge) delta = Math.ceil((lastX - (rect.right - edge)) / 3);
        if (delta) {
          const before = rail.scrollLeft;
          rail.scrollLeft += delta;
          if (rail.scrollLeft !== before) updateDrag();
        }
      }
      frame = requestAnimationFrame(autoScroll);
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (!moved) {
        if (Math.hypot(lastX - startX, lastY - startY) < 5) return;
        moved = true;
        suppressSlideClick.current = true;
        try {
          thumb.setPointerCapture(pointerId);
        } catch {
          // Pointer capture is optional.
        }
        rail.classList.add("is-reordering");
        document.body.classList.add("is-reordering-slide");
        setSelectedSlideId(item.id);
        setSelectedIds([]);
        setEditingId(null);
        frame = requestAnimationFrame(autoScroll);
      }
      updateDrag();
    };
    const cleanup = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", cancel);
      cancelAnimationFrame(frame);
      rail.classList.remove("is-reordering");
      document.body.classList.remove("is-reordering-slide");
      setSlideDrag(null);
      try {
        if (thumb.hasPointerCapture(pointerId)) thumb.releasePointerCapture(pointerId);
      } catch {
        // Ignore a pointer that is already gone.
      }
      if (moved) {
        window.setTimeout(() => {
          suppressSlideClick.current = false;
        }, 0);
      }
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (!moved) return;
      const dest = slot > from ? slot - 1 : slot;
      if (dest !== from) send({ type: "moveSlide", slideId: item.id, toIndex: dest });
    };
    const cancel = (ev?: Event) => {
      if (ev instanceof PointerEvent && ev.pointerId !== pointerId) return;
      cleanup();
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") cancel(ev);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", cancel);
  };

  return (
    <div className="editor">
      <header className="topbar">
        <FileMenu currentId={state.fileId} title={state.deck.title} slides={state.deck.slides} />
        <div className="brand">
          <span className="brand-name">Slides</span>
          <h1>{state.deck.title}</h1>
        </div>
        <div className="history" role="group" aria-label="History">
          <button
            type="button"
            className="tool"
            aria-label="Undo"
            title="Undo"
            disabled={!canUndo}
            onClick={() => {
              if (!undo()) return;
              setEditingId(null);
              setHistoryEpoch((epoch) => epoch + 1);
            }}
          >
            <HistoryIcon direction="undo" />
            Undo
          </button>
          <button
            type="button"
            className="tool"
            aria-label="Redo"
            title="Redo"
            disabled={!canRedo}
            onClick={() => {
              if (!redo()) return;
              setEditingId(null);
              setHistoryEpoch((epoch) => epoch + 1);
            }}
          >
            <HistoryIcon direction="redo" />
            Redo
          </button>
        </div>
        <div className="top-actions">
          <button type="button" className="tool" onClick={() => setTidyOpen(true)}>
            Tidy up
          </button>
          <button type="button" className="tool" onClick={() => setTelegramOpen(true)}>
            Digest
          </button>
        </div>
        <nav className="top-links" aria-label="Pages and screens">
          <a href="/approvals" target="_blank" rel="noreferrer">
            Approvals
          </a>
          <TopLinkMenu
            label="Remote"
            href="/remote"
            secondaryLabel="Remote 2"
            secondaryHref="/remote2"
          />
          <TopLinkMenu
            label="Play"
            href="/play"
            secondaryLabel="Play 2"
            secondaryHref="/play2"
          />
        </nav>
        <Status status={status} hold={state.hold} />
      </header>
      <FormatBar
        box={box}
        slidePoints={state.deck.slidePoints}
        selectionCount={selectedIds.length}
        fonts={fontFamilies}
        uploadedFonts={uploadedFonts}
        newSlideControl={
          <NewSlideMenu
            fileId={state.fileId}
            onInsert={(created) => {
              send({ type: "insertSlide", afterId: slide.id, slide: created });
              setSelectedSlideId(created.id);
              setSelectedIds([]);
              setEditingId(null);
            }}
          />
        }
        onAddBox={() => {
          const created = textBox();
          send({ type: "addBox", slideId: slide.id, box: created });
          setSelectedIds([created.id]);
          setEditingId(created.id);
        }}
        onAddImage={() => imagePickerRef.current?.click()}
        onAddShape={addShape}
        onPatch={patchBox}
        onShapePatch={patchShape}
        onAlign={align}
        onDistribute={distribute}
        onFit={(mode) => void fit(mode)}
        onImageFit={applyImageFit}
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
          if (file) void pickImage(file);
        }}
      />
      <input
        ref={attendancePickerRef}
        className="sr"
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        accept="image/png,image/jpeg,image/webp,image/gif,.png,.jpg,.jpeg,.webp,.gif"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void processAttendance(file);
        }}
      />

      <div className="workspace">
        <aside className="rail" aria-label="Slides" ref={railRef}>
          {state.deck.slides.map((item, index) => {
            const onScreen = item.id === onScreenId;
            const selected = item.id === slide?.id;
            return (
              <button
                key={item.id}
                type="button"
                data-slide-id={item.id}
                className={["thumb", selected ? "is-selected" : "", item.hidden ? "is-hidden" : "", slideDrag?.id === item.id ? "is-dragging" : ""]
                  .filter(Boolean)
                  .join(" ")}
                aria-current={onScreen ? "true" : undefined}
                aria-label={`Slide ${index + 1}. ${slideLabel(item, index + 1)}${item.hidden ? ". Hidden" : ""}${onScreen ? ". On screen" : ""}`}
                onPointerDown={(event) => {
                  suppressSlideClick.current = false;
                  beginSlideReorder(event, item, index);
                }}
                onDragStart={(event) => event.preventDefault()}
                onKeyDown={(event) => {
                  if (!event.altKey || item.kind === ATTENDANCE_KIND) return;
                  const delta =
                    event.key === "ArrowUp" || event.key === "ArrowLeft"
                      ? -1
                      : event.key === "ArrowDown" || event.key === "ArrowRight"
                        ? 1
                        : 0;
                  if (!delta) return;
                  event.preventDefault();
                  const first = state.deck.slides[0]?.kind === ATTENDANCE_KIND ? 1 : 0;
                  const dest = Math.max(first, Math.min(state.deck.slides.length - 1, index + delta));
                  if (dest !== index) send({ type: "moveSlide", slideId: item.id, toIndex: dest });
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setSelectedSlideId(item.id);
                  setSelectedIds([]);
                  setEditingId(null);
                  setMenu({ kind: "slide", slideId: item.id, x: event.clientX, y: event.clientY });
                }}
                onClick={() => {
                  if (suppressSlideClick.current) {
                    suppressSlideClick.current = false;
                    return;
                  }
                  setSelectedSlideId(item.id);
                  setSelectedIds([]);
                  setEditingId(null);
                }}
              >
                <span className="thumb-frame">
                  <SlideView slide={item} />
                </span>
                <span className="thumb-meta">
                  <span>{index + 1}</span>
                  {item.kind === ATTENDANCE_KIND ? <span className="flag">Attendance</span> : null}
                  {isSponsorSlide(item) ? <span className="flag">Sponsor</span> : null}
                  {onScreen ? <span className="flag">Screen</span> : null}
                  {item.hidden ? <span className="flag is-muted">Hidden</span> : null}
                </span>
              </button>
            );
          })}
          {slideDrag ? (
            <div
              className={
                slideDrag.vertical
                  ? "slide-drop-indicator is-vertical"
                  : "slide-drop-indicator is-horizontal"
              }
              style={{
                top: slideDrag.marker.top,
                left: slideDrag.marker.left,
                width: slideDrag.marker.width,
                height: slideDrag.marker.height,
              }}
              aria-hidden="true"
            />
          ) : null}
        </aside>

        <main
          className="canvas"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            if ((event.target as HTMLElement).closest(".slide")) return;
            selectBox("");
            setMenu(null);
          }}
        >
          {slide ? (
            <div className="stage-wrap">
              <SlideView
                slide={slide}
                editable
                selectedIds={selectedIds}
                editingId={editingId}
                onSelect={selectBox}
                onContextMenu={(boxId, x, y) => {
                  if (!boxId) {
                    setMenu({ kind: "slide", slideId: slide.id, x, y });
                    return;
                  }
                  setSelectedIds((current) =>
                    current.includes(boxId)
                      ? expandSelectionWithGroups(slide.boxes, current, boxId)
                      : expandSelectionWithGroups(slide.boxes, [boxId], boxId),
                  );
                  if (boxId !== editingId) setEditingId(null);
                  setMenu({ kind: "box", boxId, x, y });
                }}
                onEdit={setEditingId}
                onText={(boxId, text) => send({ type: "text", slideId: slide.id, boxId, text })}
                onDuplicate={addCopiedBoxes}
                canDuplicate={(count) => slide.boxes.length + count <= MAX_BOXES_PER_SLIDE}
                onFrames={(updates) => {
                  for (const update of updates) {
                    send({ type: "updateBox", slideId: slide.id, boxId: update.boxId, patch: update.patch });
                  }
                }}
              />
            </div>
          ) : null}
        </main>

        <aside className="inspector" aria-label="Slide">
          {slide ? (
            <>
              <p className="inspector-kicker">
                Slide {state.deck.slides.findIndex((item) => item.id === slide.id) + 1}
              </p>
              {slide.boxes.some((item) => !isImageBox(item) && item.text.trim()) ? (
                <h2>{slide.boxes.map((item) => (isImageBox(item) ? "" : item.text.trim())).find(Boolean)?.split("\n")[0]}</h2>
              ) : null}

              <LayersPanel
                boxes={slide.boxes}
                selectedIds={selectedIds}
                onSelect={selectBox}
                onSelectRange={selectRange}
                onReorder={(boxId, toIndex) =>
                  send({ type: "reorderBox", slideId: slide.id, boxId, toIndex })
                }
              />

              <button
                type="button"
                className="fill-button"
                disabled={slide.hidden || slide.id === onScreenId}
                onClick={() => send({ type: "index", index: visibleIndex })}
              >
                {slide.id === onScreenId ? "On screen" : "Show this slide"}
              </button>

              <div className="design-controls">
                <div className="image-controls-head">
                  <h3>Design</h3>
                </div>
                <div className="design-controls-actions">
                  <button
                    type="button"
                    className="tool"
                    disabled={attendanceSlide}
                    onClick={() => setDesignMode("apply")}
                  >
                    Apply template style…
                  </button>
                  <button
                    type="button"
                    className="tool"
                    disabled={attendanceSlide}
                    onClick={() => setDesignMode("save")}
                  >
                    Save slide as template style…
                  </button>
                </div>
                <p className="hint">
                  {attendanceSlide
                    ? "The attendance slide keeps its own layout."
                    : "Change this slide only. Other slides and archived decks keep their designs."}
                </p>
              </div>

              <div className="sponsor-control">
                <button
                  type="button"
                  className={sponsorTagged ? "switch is-on" : "switch"}
                  aria-pressed={sponsorTagged}
                  onClick={() => send({ type: "sponsor", slideId: slide.id, sponsor: !sponsorTagged })}
                >
                  <span className="switch-track">
                    <span className="switch-knob" />
                  </span>
                  <span>Sponsor slide</span>
                </button>
                {slide.sponsor !== undefined ? (
                  <button
                    type="button"
                    className="link-button"
                    onClick={() => send({ type: "sponsor", slideId: slide.id, sponsor: null })}
                  >
                    Use automatic tag
                  </button>
                ) : null}
              </div>
              <p className="hint">
                {slide.sponsor !== undefined
                  ? slide.sponsor
                    ? "Always included in the sponsorship digest."
                    : "Kept out of the sponsorship digest."
                  : sponsorTagged
                    ? "Tagged automatically because the slide text mentions sponsor."
                    : "Not tagged automatically. Turn this on to include it."}
              </p>

              {attendanceSlide ? (
                <AttendancePanel
                  slide={slide}
                  busy={attendanceBusy}
                  note={attendanceNote}
                  error={attendanceError}
                  onUpload={() => attendancePickerRef.current?.click()}
                />
              ) : null}

              {box ? (
                <div className="object-lock">
                  <button
                    type="button"
                    className={box.positionLocked ? "tool is-on" : "tool"}
                    aria-pressed={Boolean(box.positionLocked)}
                    disabled={Boolean(box.locked)}
                    onClick={() =>
                      send({
                        type: "updateBox",
                        slideId: slide.id,
                        boxId: box.id,
                        patch: { positionLocked: !box.positionLocked },
                      })
                    }
                  >
                    {box.positionLocked ? "Unlock position" : "Lock position"}
                  </button>
                  <button
                    type="button"
                    className={box.locked ? "tool is-on" : "tool"}
                    aria-pressed={Boolean(box.locked)}
                    onClick={() =>
                      send({
                        type: "updateBox",
                        slideId: slide.id,
                        boxId: box.id,
                        patch: { locked: !box.locked },
                      })
                    }
                  >
                    {box.locked ? "Unlock object" : "Lock object"}
                  </button>
                  <span className="hint">
                    {box.locked
                      ? "Position and content are protected."
                      : box.positionLocked
                        ? isImageBox(box)
                          ? "Position is locked. Adjust the image here."
                          : isShapeBox(box)
                            ? "Position is locked. Adjust the shape here."
                            : "Position is locked. Double-click the text to edit."
                        : "Prevent accidental changes."}
                  </span>
                </div>
              ) : null}

              {!selectedShape ? (
                <label className="field">
                  <span>{selectedImage ? "Image" : box ? "Selected line" : "Line"}</span>
                  <textarea
                    ref={lineField}
                    rows={4}
                    disabled={!box || selectedImage || Boolean(box.locked)}
                    placeholder={
                      selectedImage
                        ? "Scale to slide fills the slide. Keep proportions leaves the photo uncropped."
                        : box
                          ? box.locked
                            ? "Unlock this object to edit the text."
                            : ""
                          : "Select a line on the slide"
                    }
                    defaultValue={box && !selectedImage ? box.text : ""}
                    onInput={(event) => {
                      if (!box || selectedImage || box.locked) return;
                      send({
                        type: "text",
                        slideId: slide.id,
                        boxId: box.id,
                        text: event.currentTarget.value,
                      });
                    }}
                  />
                </label>
              ) : null}
              {box && isShapeBox(box) ? (
                <ShapeControls
                  box={box}
                  locked={Boolean(box.locked)}
                  slidePoints={state.deck.slidePoints}
                  onPatch={patchShape}
                />
              ) : null}
              {box && isImageBox(box) ? (
                <div className="image-controls">
                  <div className="image-controls-head">
                    <h3>Image adjustments</h3>
                    <div className="image-controls-actions">
                      <button
                        type="button"
                        className="link-button"
                        disabled={Boolean(box.locked)}
                        onClick={() => useAsBackground(box)}
                      >
                        Set as background
                      </button>
                      <button
                        type="button"
                        className="link-button"
                        disabled={Boolean(box.locked)}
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
                  </div>
                  {isSvgBox(box) ? (
                    <div className="image-tint" role="group" aria-label="SVG color">
                      <span>SVG color</span>
                      <button
                        type="button"
                        className={!box.tint ? "tool is-on" : "tool"}
                        aria-pressed={!box.tint}
                        disabled={Boolean(box.locked)}
                        onClick={() => patchImage({ tint: null })}
                      >
                        Original
                      </button>
                      <button
                        type="button"
                        className={box.tint === "white" ? "tool is-on" : "tool"}
                        aria-pressed={box.tint === "white"}
                        disabled={Boolean(box.locked)}
                        onClick={() => patchImage({ tint: "white" })}
                      >
                        White
                      </button>
                      <button
                        type="button"
                        className={box.tint === "black" ? "tool is-on" : "tool"}
                        aria-pressed={box.tint === "black"}
                        disabled={Boolean(box.locked)}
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
                      disabled={Boolean(box.locked)}
                      value={box.rotation ?? 0}
                      onChange={(event) => patchImage({ rotation: Number(event.currentTarget.value) })}
                    />
                    <output>{Math.round(box.rotation ?? 0)}°</output>
                  </label>
                  <div className="image-flips">
                    <button
                      type="button"
                      className={box.flipX ? "tool is-on" : "tool"}
                      aria-pressed={Boolean(box.flipX)}
                      disabled={Boolean(box.locked)}
                      onClick={() => patchImage({ flipX: !box.flipX })}
                    >
                      Flip horizontal
                    </button>
                    <button
                      type="button"
                      className={box.flipY ? "tool is-on" : "tool"}
                      aria-pressed={Boolean(box.flipY)}
                      disabled={Boolean(box.locked)}
                      onClick={() => patchImage({ flipY: !box.flipY })}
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
                      disabled={Boolean(box.locked)}
                      value={Math.round((box.opacity ?? 1) * 100)}
                      onChange={(event) => patchImage({ opacity: Number(event.currentTarget.value) / 100 })}
                    />
                    <output>{Math.round((box.opacity ?? 1) * 100)}%</output>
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
                            disabled={Boolean(box.locked)}
                            value={Math.round((box[key] ?? 0) * 100)}
                            onChange={(event) => {
                              const percent = Number(event.currentTarget.value);
                              if (Number.isFinite(percent)) {
                                patchImage({ [key]: Math.max(0, Math.min(45, percent)) / 100 } as BoxPatch);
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
                {attendanceSlide
                  ? "The attendance slide always stays first. You can disable it from the slide menu, but it cannot be deleted."
                  : "New slide opens a menu with Blank slide and the styles from your default template. Add a text box, image, or shape, then right-click to duplicate, group, or delete. Shift-click layers to select a range. Hold Option while dragging to duplicate; add Shift to lock the move to one axis. Ctrl+C copies the selection and Ctrl+Shift+V pastes it in place (⌘ on a Mac)."}
              </p>
              {box && !isImageBox(box) && !isShapeBox(box) ? <p className="font-note">{box.fontFamily}</p> : null}

              <SecondsField
                label="Auto-advance"
                value={slide.advanceSeconds ?? null}
                placeholder={`Deck default (${state.deck.advanceSeconds ?? DEFAULT_ADVANCE_SECONDS}s)`}
                onCommit={(seconds) => send({ type: "slideTiming", slideId: slide.id, seconds })}
              />
              <SecondsField
                label="Deck default"
                value={state.deck.advanceSeconds ?? DEFAULT_ADVANCE_SECONDS}
                placeholder={`${DEFAULT_ADVANCE_SECONDS}s`}
                onCommit={(seconds) => {
                  if (seconds !== null) send({ type: "deckTiming", seconds });
                }}
              />
              <p className="hint">
                Auto-advance uses this slide's seconds when set, otherwise the deck default. Turn Auto on from
                the remote.
              </p>

            </>
          ) : null}
        </aside>
      </div>
      {menu ? <ContextMenu x={menu.x} y={menu.y} items={menuItems()} onClose={() => setMenu(null)} /> : null}
      {tidyOpen ? (
        <TidyPanel
          slides={state.deck.slides}
          slidePoints={state.deck.slidePoints}
          currentSlideId={slide.id}
          onApply={applySlides}
          onClose={() => setTidyOpen(false)}
        />
      ) : null}
      {telegramOpen ? <TelegramPanel onClose={() => setTelegramOpen(false)} /> : null}
      {designMode === "apply" ? (
        <ApplyStylePanel
          fileId={state.fileId}
          slide={slide}
          onApply={(next) => {
            applySlides(state.deck.slides.map((item) => (item.id === slide.id ? next : item)));
            setSelectedIds([]);
            setEditingId(null);
            setDesignMode(null);
            setDesignToast("Design applied to this slide.");
          }}
          onClose={() => setDesignMode(null)}
        />
      ) : null}
      {designMode === "save" ? (
        <SaveStylePanel
          fileId={state.fileId}
          slide={slide}
          deckTitle={state.deck.title}
          slidePoints={state.deck.slidePoints}
          onSaved={(message) => {
            setDesignMode(null);
            setDesignToast(message);
          }}
          onClose={() => setDesignMode(null)}
        />
      ) : null}
      {pendingImage ? (
        <div className="sheet-back" role="presentation" onClick={() => setPendingImage(null)}>
          <div className="sheet" role="dialog" aria-labelledby="place-image-title" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-head">
              <h2 id="place-image-title">Place image</h2>
              <button type="button" className="tool" onClick={() => setPendingImage(null)}>
                Cancel
              </button>
            </div>
            <div className="place-actions">
              <button type="button" className="fill-button" onClick={() => placeImage("cover")}>
                Scale to slide
              </button>
              <button type="button" className="tool place-secondary" onClick={() => placeImage("contain")}>
                Keep proportions
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {imageBusy ? (
        <div className="sheet-back" role="status">
          <p className="sheet-busy">{imageBusy}</p>
        </div>
      ) : null}
      {imageError ? <p className="file-toast image-toast">{imageError}</p> : null}
      {designToast ? <p className="file-toast image-toast is-note">{designToast}</p> : null}
    </div>
  );
}

function SecondsField({
  label,
  value,
  placeholder,
  onCommit,
}: {
  label: string;
  value: number | null;
  placeholder: string;
  onCommit: (seconds: number | null) => void;
}) {
  const [text, setText] = useState(value === null ? "" : String(value));
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) setText(value === null ? "" : String(value));
  }, [value]);

  const commit = () => {
    editing.current = false;
    const trimmed = text.trim();
    if (!trimmed) {
      setText(value === null ? "" : String(value));
      onCommit(null);
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setText(value === null ? "" : String(value));
      return;
    }
    const seconds = Math.min(MAX_ADVANCE_SECONDS, Math.max(MIN_ADVANCE_SECONDS, Math.round(parsed)));
    setText(String(seconds));
    onCommit(seconds);
  };

  return (
    <label className="field">
      <span>{label}</span>
      <input
        type="number"
        inputMode="numeric"
        min={MIN_ADVANCE_SECONDS}
        max={MAX_ADVANCE_SECONDS}
        step={1}
        value={text}
        placeholder={placeholder}
        onFocus={() => {
          editing.current = true;
        }}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
      />
    </label>
  );
}

function HistoryIcon({ direction }: { direction: "undo" | "redo" }) {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" style={direction === "redo" ? { transform: "scaleX(-1)" } : undefined}>
      <path d="M3.5 6.5h7a2.5 2.5 0 0 1 0 5H8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M6 3.8 3.5 6.5 6 9.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function TopLinkMenu({
  label,
  href,
  secondaryLabel,
  secondaryHref,
}: {
  label: string;
  href: string;
  secondaryLabel: string;
  secondaryHref: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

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

  return (
    <div className={open ? "nav-menu-wrap is-open" : "nav-menu-wrap"} ref={rootRef}>
      <a className="nav-main-link" href={href} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
        {label}
      </a>
      <button
        type="button"
        className="nav-caret"
        aria-label={`More ${label} options`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <span aria-hidden="true" />
      </button>
      {open ? (
        <div className="nav-dropdown" role="menu" aria-label={`${label} options`}>
          <a role="menuitem" href={secondaryHref} target="_blank" rel="noreferrer" onClick={() => setOpen(false)}>
            <strong>{secondaryLabel}</strong>
            <span>Second screen</span>
          </a>
        </div>
      ) : null}
    </div>
  );
}

function Status({ status, hold }: { status: ConnectionStatus; hold: boolean }) {
  const label =
    status === "live" ? (hold ? "Screen held" : "Live") : status === "reconnecting" ? "Reconnecting" : "Connecting";
  const tone = status !== "live" ? "wait" : hold ? "held" : "live";
  return (
    <p className={`status is-${tone}`}>
      <span className="status-dot" aria-hidden="true" />
      {label}
    </p>
  );
}
