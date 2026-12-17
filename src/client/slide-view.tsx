import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import {
  SLIDE_BACKGROUND,
  SLIDE_POINTS,
  fontStyleKeyword,
  imageTintFilter,
  isImageBox,
  isShapeBox,
  type Slide,
  type TextBox,
} from "../shared/types";
import { imagePlacement } from "./media";

type Stage = { w: number; h: number };
type Frame = Pick<TextBox, "x" | "y" | "w" | "h">;
type FramePatch = Partial<Frame> & { fontSize?: number };
type FrameUpdate = { boxId: string; patch: FramePatch };
type Handle = "n" | "s" | "e" | "w" | "nw" | "ne" | "sw" | "se";

const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

export function SlideView({
  slide,
  editable = false,
  selectedIds = [],
  editingId,
  onSelect,
  onEdit,
  onText,
  onFrames,
  onContextMenu,
}: {
  slide: Slide;
  editable?: boolean;
  selectedIds?: string[];
  editingId?: string | null;
  onSelect?: (boxId: string, shift?: boolean) => void;
  onEdit?: (boxId: string | null) => void;
  onText?: (boxId: string, text: string) => void;
  onFrames?: (updates: FrameUpdate[]) => void;
  onContextMenu?: (boxId: string, x: number, y: number) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const [stage, setStage] = useState<Stage>({ w: 0, h: 0 });
  const [drafts, setDrafts] = useState<Record<string, FramePatch> | null>(null);

  useEffect(() => {
    const element = frameRef.current;
    if (!element) return;
    const measure = () => setStage({ w: element.clientWidth, h: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div
      className={editable ? "slide is-editable" : "slide"}
      ref={frameRef}
      style={{ backgroundColor: slide.backgroundColor ?? SLIDE_BACKGROUND }}
      onPointerDown={
        editable
          ? () => {
              onSelect?.("");
              onEdit?.(null);
            }
          : undefined
      }
      onContextMenu={
        editable
          ? (event) => {
              event.preventDefault();
              onContextMenu?.("", event.clientX, event.clientY);
            }
          : undefined
      }
    >
      {slide.background ? (
        <img
          className="slide-art"
          src={slide.background}
          alt=""
          draggable={false}
          decoding="async"
          style={{ filter: imageTintFilter(slide.backgroundTint) }}
        />
      ) : null}
      {stage.h > 0
        ? slide.boxes.map((box) => {
            const patch = drafts?.[box.id];
            const shown = patch ? { ...box, ...patch } : box;
            return (
              <Line
                key={box.id}
                box={shown}
                allBoxes={slide.boxes}
                stage={stage}
                editable={editable}
                selected={selectedIds.includes(box.id)}
                selectedIds={selectedIds}
                handles={selectedIds[selectedIds.length - 1] === box.id && !box.locked && !box.positionLocked}
                editing={editingId === box.id && !isImageBox(box) && !isShapeBox(box) && !box.locked}
                onSelect={onSelect}
                onEdit={onEdit}
                onText={onText}
                onContextMenu={onContextMenu}
                onDraft={(updates) =>
                  setDrafts((current) => {
                    const next = { ...(current ?? {}) };
                    for (const update of updates) next[update.boxId] = update.patch;
                    return next;
                  })
                }
                onCommit={(updates) => {
                  setDrafts(null);
                  onFrames?.(updates);
                }}
              />
            );
          })
        : null}
    </div>
  );
}

function Line({
  box,
  allBoxes,
  stage,
  editable,
  selected,
  selectedIds,
  handles,
  editing,
  onSelect,
  onEdit,
  onText,
  onContextMenu,
  onDraft,
  onCommit,
}: {
  box: TextBox;
  allBoxes: TextBox[];
  stage: Stage;
  editable: boolean;
  selected: boolean;
  selectedIds: string[];
  handles: boolean;
  editing: boolean;
  onSelect?: (boxId: string, shift?: boolean) => void;
  onEdit?: (boxId: string | null) => void;
  onText?: (boxId: string, text: string) => void;
  onContextMenu?: (boxId: string, x: number, y: number) => void;
  onDraft: (updates: FrameUpdate[]) => void;
  onCommit: (updates: FrameUpdate[]) => void;
}) {
  const textRef = useRef<HTMLDivElement>(null);
  const image = isImageBox(box);
  const shape = isShapeBox(box);
  const empty = !image && !shape && box.text.trim().length === 0;

  useEffect(() => {
    const element = textRef.current;
    if (!element || (editing && document.activeElement === element)) return;
    if (element.innerText !== box.text) element.innerText = box.text;
  }, [box.text, editing]);

  useEffect(() => {
    if (editing) textRef.current?.focus();
  }, [editing]);

  if (!editable && empty) return null;

  const justify =
    box.anchor === "center" ? "center" : box.anchor === "end" ? "flex-end" : "flex-start";

  const gesture = (handle?: Handle) => (event: ReactPointerEvent) => {
    if (!editable || event.button !== 0) return;
    event.stopPropagation();
    const shift = event.shiftKey;

    // While typing, keep caret placement and text selection inside the box.
    if (!handle && editing) return;

    if (handle) {
      event.preventDefault();
      onSelect?.(box.id, false);
      if (box.locked || box.positionLocked) return;
      onEdit?.(null);
      const start = {
        pointerX: event.clientX,
        pointerY: event.clientY,
        frame: { x: box.x, y: box.y, w: box.w, h: box.h },
      };
      const angle = image ? ((box.rotation ?? 0) * Math.PI) / 180 : 0;
      let latest: FramePatch = start.frame;
      let moved = false;

      const onMove = (ev: PointerEvent) => {
        const dx = (ev.clientX - start.pointerX) / stage.w;
        const dy = (ev.clientY - start.pointerY) / stage.h;
        if (!moved && Math.hypot(ev.clientX - start.pointerX, ev.clientY - start.pointerY) < 3) return;
        moved = true;
        let localDx = dx;
        let localDy = dy;
        if (angle) {
          const pixelX = dx * stage.w;
          const pixelY = dy * stage.h;
          const cos = Math.cos(-angle);
          const sin = Math.sin(-angle);
          localDx = (pixelX * cos - pixelY * sin) / stage.w;
          localDy = (pixelX * sin + pixelY * cos) / stage.h;
        }
        const frame = resize(start.frame, handle, localDx, localDy);
        latest = textScalePatch(start.frame, frame, handle, box, ev.shiftKey);
        onDraft([{ boxId: box.id, patch: latest }]);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (moved) onCommit([{ boxId: box.id, patch: latest }]);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      return;
    }

    // Shift-click toggles selection. A plain click on one of several selected
    // boxes keeps the group so a drag moves all of them.
    let groupIds: string[];
    let collapseOnClick = false;
    let toggleOffOnClick = false;
    if (shift) {
      if (selected) {
        // Defer the toggle until release: holding Shift and dragging keeps
        // the selection and locks movement to one axis.
        if (box.locked || box.positionLocked) {
          onSelect?.(box.id, true);
          return;
        }
        toggleOffOnClick = true;
        groupIds = selectedIds;
      } else {
        onSelect?.(box.id, true);
        groupIds = [...selectedIds, box.id];
      }
    } else if (selected) {
      groupIds = selectedIds;
      collapseOnClick = selectedIds.length > 1;
    } else {
      onSelect?.(box.id, false);
      groupIds = [box.id];
    }
    // Keep Shift-click and group drags from selecting page text.
    window.getSelection()?.removeAllRanges();
    if (box.locked || box.positionLocked) {
      if (collapseOnClick) onSelect?.(box.id, false);
      return;
    }
    onEdit?.(null);

    const group = allBoxes
      .filter((item) => groupIds.includes(item.id) && !item.locked && !item.positionLocked)
      .map((item) => ({ id: item.id, frame: { x: item.x, y: item.y, w: item.w, h: item.h } }));
    if (!group.some((item) => item.id === box.id)) {
      group.push({ id: box.id, frame: { x: box.x, y: box.y, w: box.w, h: box.h } });
    }
    const bounds = group.reduce(
      (acc, item) => ({
        minX: Math.min(acc.minX, item.frame.x),
        minY: Math.min(acc.minY, item.frame.y),
        maxX: Math.max(acc.maxX, item.frame.x + item.frame.w),
        maxY: Math.max(acc.maxY, item.frame.y + item.frame.h),
      }),
      { minX: 1, minY: 1, maxX: 0, maxY: 0 },
    );
    const startX = event.clientX;
    const startY = event.clientY;
    let moved = false;
    let latest: FrameUpdate[] = [];

    const onMove = (ev: PointerEvent) => {
      const pixelX = ev.clientX - startX;
      const pixelY = ev.clientY - startY;
      if (!moved && Math.hypot(pixelX, pixelY) < 3) return;
      moved = true;
      let dx = pixelX / stage.w;
      let dy = pixelY / stage.h;
      // Shift locks a drag to the stronger axis.
      if (ev.shiftKey) {
        if (Math.abs(pixelX) >= Math.abs(pixelY)) dy = 0;
        else dx = 0;
      }
      dx = Math.min(Math.max(dx, -bounds.minX), 1 - bounds.maxX);
      dy = Math.min(Math.max(dy, -bounds.minY), 1 - bounds.maxY);
      latest = group.map((item) => ({
        boxId: item.id,
        patch: { x: item.frame.x + dx, y: item.frame.y + dy },
      }));
      onDraft(latest);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (moved) onCommit(latest);
      else if (toggleOffOnClick) onSelect?.(box.id, true);
      else if (collapseOnClick) onSelect?.(box.id, false);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div
      className={[
        "line",
        image ? "is-image" : "",
        shape ? "is-shape" : "",
        selected ? "is-selected" : "",
        editing ? "is-editing" : "",
        empty ? "is-empty" : "",
        box.locked ? "is-locked" : "",
        box.positionLocked ? "is-position-locked" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{
        left: `${box.x * 100}%`,
        top: `${box.y * 100}%`,
        width: `${box.w * 100}%`,
        height: `${box.h * 100}%`,
        padding:
          image || shape
            ? 0
            : `${stage.h * box.padTop}px ${stage.w * box.padRight}px ${stage.h * box.padBottom}px ${stage.w * box.padLeft}px`,
        justifyContent: justify,
        color: box.color,
        textAlign: box.align,
        transform: image
          ? `rotate(${box.rotation ?? 0}deg) scaleX(${box.flipX ? -1 : 1}) scaleY(${box.flipY ? -1 : 1})`
          : undefined,
      }}
      role={shape ? "img" : undefined}
      aria-label={shape ? box.name : undefined}
      onPointerDown={gesture()}
      onContextMenu={(event) => {
        if (!editable || editing) return;
        event.preventDefault();
        event.stopPropagation();
        onContextMenu?.(box.id, event.clientX, event.clientY);
      }}
      onDoubleClick={(event) => {
        if (!editable || image || shape || box.locked) return;
        event.stopPropagation();
        onEdit?.(box.id);
      }}
    >
      {isImageBox(box) ? (
        <div
          className="line-art"
          role="img"
          aria-label={box.name}
          style={{ ...imageStyle(box, stage), opacity: box.opacity ?? 1, filter: imageTintFilter(box.tint) }}
        />
      ) : isShapeBox(box) ? (
        <ShapeArt box={box} stage={stage} />
      ) : (
        <div
          ref={textRef}
          className="line-text"
          contentEditable={editable && editing && !box.locked}
          suppressContentEditableWarning
          role={editable ? "textbox" : undefined}
          aria-label={box.text || "Empty text box"}
          spellCheck={false}
          style={{
            fontFamily: `"${box.fontFamily}", Arial, sans-serif`,
            fontSize: `${stage.h * box.fontSize}px`,
            fontStyle: fontStyleKeyword(box.italic),
            fontWeight: box.fontWeight ?? 400,
          }}
          onInput={(event) => {
            const value = event.currentTarget.innerText.replace(/\n$/, "");
            onText?.(box.id, value);
          }}
          onBlur={() => onEdit?.(null)}
        />
      )}
      {editable && handles
        ? HANDLES.map((handle) => (
            <span
              key={handle}
              className={`handle handle-${handle}`}
              data-handle={handle}
              onPointerDown={gesture(handle)}
            />
          ))
        : null}
    </div>
  );
}

/** Draw a vector shape inside its frame, using pixel geometry so circles and corners stay even. */
function ShapeArt({ box, stage }: { box: TextBox; stage: Stage }) {
  const w = Math.max(1, box.w * stage.w);
  const h = Math.max(1, box.h * stage.h);
  const shape = box.shape ?? "rect";
  const radius = Math.min(0.5, Math.max(0, box.cornerRadius ?? 0)) * Math.min(w, h);
  let art;
  if (shape === "ellipse") {
    art = <ellipse cx={w / 2} cy={h / 2} rx={w / 2} ry={h / 2} />;
  } else if (shape === "triangle") {
    art = <polygon points={`${w / 2},0 ${w},${h} 0,${h}`} />;
  } else if (shape === "diamond") {
    art = <polygon points={`${w / 2},0 ${w},${h / 2} ${w / 2},${h} 0,${h / 2}`} />;
  } else if (shape === "arrow") {
    art = (
      <polygon
        points={`0,${h * 0.3} ${w * 0.6},${h * 0.3} ${w * 0.6},${h * 0.05} ${w},${h * 0.5} ${w * 0.6},${h * 0.95} ${w * 0.6},${h * 0.7} 0,${h * 0.7}`}
      />
    );
  } else {
    art = <rect x="0" y="0" width={w} height={h} rx={radius} ry={radius} />;
  }
  return (
    <svg
      className="line-art shape-art"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      style={{ opacity: box.opacity ?? 1 }}
    >
      <g fill={box.color}>{art}</g>
    </svg>
  );
}

/** Map the current frame, fit, and source crop to a CSS background cover. */
function imageStyle(box: TextBox, stage: Stage): CSSProperties {
  if (!isImageBox(box)) return {};
  const frameW = box.w * stage.w;
  const frameH = box.h * stage.h;
  const placement = imagePlacement(box, frameW, frameH);
  if (!placement) return {};
  return {
    backgroundImage: `url("${box.src}")`,
    backgroundSize: `${placement.imageW}px ${placement.imageH}px`,
    backgroundPosition: `${placement.offsetX}px ${placement.offsetY}px`,
    backgroundRepeat: "no-repeat",
  };
}

/** Scale a text box's font only on corners or with Shift; side handles keep the font size. */
function textScalePatch(
  start: Frame,
  frame: Frame,
  handle: Handle | undefined,
  box: TextBox,
  shift: boolean,
): FramePatch {
  if (!handle || isImageBox(box) || isShapeBox(box)) return frame;
  const horizontal = handle.includes("e") || handle.includes("w");
  const vertical = handle.includes("n") || handle.includes("s");
  const corner = horizontal && vertical;
  if (!corner && !shift) return frame;
  const scale = corner
    ? Math.min(frame.w / start.w, frame.h / start.h)
    : horizontal
      ? frame.w / start.w
      : frame.h / start.h;
  if (!Number.isFinite(scale) || scale <= 0) return frame;
  return {
    ...frame,
    fontSize: Math.min(1, Math.max(8 / SLIDE_POINTS, box.fontSize * scale)),
  };
}

function resize(start: Frame, handle: Handle, dx: number, dy: number): Frame {
  let { x, y, w, h } = start;
  if (handle.includes("e")) w += dx;
  if (handle.includes("s")) h += dy;
  if (handle.includes("w")) {
    x += dx;
    w -= dx;
  }
  if (handle.includes("n")) {
    y += dy;
    h -= dy;
  }
  if (w < 0.04) {
    if (handle.includes("w")) x -= 0.04 - w;
    w = 0.04;
  }
  if (h < 0.03) {
    if (handle.includes("n")) y -= 0.03 - h;
    h = 0.03;
  }
  return fit({ x, y, w, h });
}

function fit(frame: Frame): Frame {
  const w = Math.min(1, Math.max(0.04, frame.w));
  const h = Math.min(1, Math.max(0.03, frame.h));
  const x = Math.min(Math.max(0, frame.x), 1 - w);
  const y = Math.min(Math.max(0, frame.y), 1 - h);
  return { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
}
