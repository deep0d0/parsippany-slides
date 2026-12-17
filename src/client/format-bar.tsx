import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  FONT_FAMILIES,
  FONT_WEIGHT_OPTIONS,
  LINE_STROKE_MAX,
  LINE_STROKE_MAX_POINTS,
  LINE_STROKE_MIN_POINTS,
  SHAPE_KINDS,
  SHAPE_LABELS,
  SLIDE_POINTS,
  fontWeightLabel,
  isImageBox,
  clampLineStroke,
  isShapeBox,
  isShapeKind,
  variableWeightRange,
  type BoxPatch,
  type ImageFit,
  type ShapeKind,
  type TextBox,
  type UploadedFont,
} from "../shared/types";
import type { AlignEdge, AlignTarget, DistributeAxis } from "./align";
import type { FitMode } from "./fit-text";

const SWATCHES = ["#FFFFFF", "#F6E7C1", "#E4C27A", "#F4F4F6", "#1C1C1F", "#7A1F2B"];
const ALIGN_EDGES: { edge: AlignEdge; label: string }[] = [
  { edge: "left", label: "Left" },
  { edge: "center", label: "Center" },
  { edge: "right", label: "Right" },
  { edge: "top", label: "Top" },
  { edge: "middle", label: "Middle" },
  { edge: "bottom", label: "Bottom" },
];
const INSERT_SHAPES: { id: string; label: string; shape: ShapeKind; rounded: boolean; cornerRadius: number }[] = [
  { id: "rect", label: "Rectangle", shape: "rect", rounded: false, cornerRadius: 0 },
  { id: "rounded", label: "Rounded rectangle", shape: "rect", rounded: true, cornerRadius: 0.18 },
  { id: "ellipse", label: "Ellipse", shape: "ellipse", rounded: false, cornerRadius: 0 },
  { id: "triangle", label: "Triangle", shape: "triangle", rounded: false, cornerRadius: 0 },
  { id: "diamond", label: "Diamond", shape: "diamond", rounded: false, cornerRadius: 0 },
  { id: "arrow", label: "Arrow", shape: "arrow", rounded: false, cornerRadius: 0 },
  { id: "line", label: "Line", shape: "line", rounded: false, cornerRadius: 0 },
];

export function FormatBar({
  box,
  slidePoints = SLIDE_POINTS,
  selectionCount,
  onAddBox,
  onAddImage,
  onAddShape,
  onPatch,
  onShapePatch,
  onAlign,
  onDistribute,
  onFit,
  onImageFit,
  fonts = FONT_FAMILIES,
  uploadedFonts = [],
  newSlideControl,
}: {
  box: TextBox | null;
  slidePoints?: number;
  selectionCount: number;
  onAddBox: () => void;
  onAddImage: () => void;
  onAddShape: (shape: ShapeKind, cornerRadius: number) => void;
  onPatch: (patch: BoxPatch) => void;
  onShapePatch: (patch: BoxPatch) => void;
  onAlign: (edge: AlignEdge, target: AlignTarget) => void;
  onDistribute: (axis: DistributeAxis, target: AlignTarget) => void;
  onFit: (mode: FitMode) => void;
  onImageFit: (fit: ImageFit) => void;
  fonts?: readonly string[];
  uploadedFonts?: readonly UploadedFont[];
  newSlideControl?: ReactNode;
}) {
  const image = box ? isImageBox(box) : false;
  const shapeBox = box && isShapeBox(box) ? box : null;
  const text = image || !box || shapeBox ? null : box;
  const locked = Boolean(box?.locked);
  const frameLocked = locked || Boolean(box?.positionLocked);
  const points = text ? Math.round(text.fontSize * slidePoints) : 80;
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);
  const [alignTarget, setAlignTarget] = useState<AlignTarget>("slide");
  const [openMenu, setOpenMenu] = useState<"align" | "more" | "color" | "shape" | null>(null);
  const alignOpen = openMenu === "align";
  const moreOpen = openMenu === "more";
  const colorOpen = openMenu === "color";
  const shapeOpen = openMenu === "shape";
  const alignRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const colorRef = useRef<HTMLDivElement>(null);
  const shapeRef = useRef<HTMLDivElement>(null);
  const alignMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const colorMenuRef = useRef<HTMLDivElement>(null);
  const shapeMenuRef = useRef<HTMLDivElement>(null);
  const alignStyle = useMenuPosition(alignOpen, alignRef, alignMenuRef);
  const moreStyle = useMenuPosition(moreOpen, moreRef, moreMenuRef);
  const colorStyle = useMenuPosition(colorOpen, colorRef, colorMenuRef);
  const shapeStyle = useMenuPosition(shapeOpen, shapeRef, shapeMenuRef);
  const closeMenu = useCallback(() => setOpenMenu(null), []);
  const canDistribute = alignTarget === "slide" ? selectionCount >= 2 : selectionCount >= 3;
  const fontOptions = text && !fonts.includes(text.fontFamily) ? [text.fontFamily, ...fonts] : fonts;
  const selectedFamily = text?.fontFamily.toLowerCase() ?? "";
  const selectedFace =
    uploadedFonts.find(
      (font) => font.style === "normal" && font.family.toLowerCase() === selectedFamily,
    ) ?? uploadedFonts.find((font) => font.family.toLowerCase() === selectedFamily);
  const weightRange = selectedFace ? variableWeightRange(selectedFace) : null;
  const currentWeight = text?.fontWeight ?? 400;
  const showWeight = Boolean(text && (weightRange || currentWeight !== 400));
  const color = shapeBox ? shapeBox.color : (text?.color ?? "#FFFFFF");
  const colorLabel = shapeBox
    ? shapeBox.shape === "line"
      ? "Line color"
      : "Shape fill color"
    : "Text color";
  const baseWeights = FONT_WEIGHT_OPTIONS.filter(
    (option) => !weightRange || (option.value >= weightRange[0] && option.value <= weightRange[1]),
  );
  const weightOptions = baseWeights.some((option) => option.value === currentWeight)
    ? baseWeights
    : [...baseWeights, { value: currentWeight, label: `${fontWeightLabel(currentWeight)}` }];

  useEffect(() => {
    setSizeDraft(null);
    setOpenMenu(null);
  }, [box?.id]);

  useEffect(() => {
    if (selectionCount < 2 && alignTarget === "selection") setAlignTarget("slide");
  }, [alignTarget, selectionCount]);

  useDismiss(alignOpen, closeMenu, alignRef);
  useDismiss(moreOpen, closeMenu, moreRef);
  useDismiss(colorOpen, closeMenu, colorRef);
  useDismiss(shapeOpen, closeMenu, shapeRef);

  const commitSize = (raw: string) => {
    const next = Number(raw);
    if (Number.isFinite(next) && next >= 8 && next <= slidePoints) onPatch({ fontSize: next / slidePoints });
    setSizeDraft(null);
  };

  const toggleMenu = (menu: "align" | "more" | "color" | "shape") => {
    setOpenMenu((current) => (current === menu ? null : menu));
  };

  const applyColor = (value: string) => {
    if (shapeBox) onShapePatch({ color: value });
    else onPatch({ color: value });
  };

  const focusFirstFromKeys = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    menu: "more" | "shape",
    menuRef: RefObject<HTMLDivElement | null>,
  ) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    event.preventDefault();
    setOpenMenu(menu);
    requestAnimationFrame(() => {
      const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
      if (!items?.length) return;
      items[event.key === "ArrowUp" ? items.length - 1 : 0]?.focus();
    });
  };

  const colorControl = (
    <div className="overflow-wrap" ref={colorRef}>
      <button
        type="button"
        className={colorOpen ? "tool is-icon color-trigger is-on" : "tool is-icon color-trigger"}
        aria-label={colorLabel}
        title={colorLabel}
        aria-haspopup="dialog"
        aria-expanded={colorOpen}
        disabled={shapeBox ? locked : !text || locked}
        onClick={() => toggleMenu("color")}
      >
        <span className="color-dot" style={{ background: color }} aria-hidden="true" />
      </button>
      {colorOpen && (shapeBox || text) ? (
        <div
          className="overflow-menu color-menu"
          role="dialog"
          aria-label={colorLabel}
          ref={colorMenuRef}
          style={colorStyle}
        >
          <p className="overflow-heading">
            {shapeBox ? (shapeBox.shape === "line" ? "Line color" : "Shape fill") : "Text color"}
          </p>
          <div className="color-swatches">
            {SWATCHES.map((swatch) => (
              <button
                key={swatch}
                type="button"
                className={color.toLowerCase() === swatch.toLowerCase() ? "swatch is-on" : "swatch"}
                style={{ background: swatch }}
                aria-label={swatch}
                aria-pressed={color.toLowerCase() === swatch.toLowerCase()}
                disabled={locked}
                onClick={() => {
                  applyColor(swatch);
                  closeMenu();
                }}
              />
            ))}
          </div>
          <label className="color-custom">
            <span>Custom</span>
            <input
              className="color-input"
              type="color"
              aria-label="Custom color"
              disabled={locked}
              value={/^#[0-9a-fA-F]{6}$/.test(color) ? color : "#FFFFFF"}
              onChange={(event) => applyColor(event.target.value)}
            />
            <code>{color.toUpperCase()}</code>
          </label>
        </div>
      ) : null}
    </div>
  );

  return (
    <div className="ribbon" role="toolbar" aria-label="Slide formatting">
      <div className="ribbon-group" role="group" aria-label="Insert">
        {newSlideControl}
        <button type="button" className="tool is-icon" aria-label="Add text box" title="Add text box" onClick={onAddBox}>
          <TextBoxIcon />
        </button>
        <button type="button" className="tool is-icon" aria-label="Add image" title="Add image" onClick={onAddImage}>
          <ImageIcon />
        </button>
        <div className="overflow-wrap" ref={shapeRef}>
          <button
            type="button"
            className={shapeOpen ? "tool shape-trigger is-on" : "tool shape-trigger"}
            aria-label="Add shape"
            title="Add shape"
            aria-haspopup="menu"
            aria-expanded={shapeOpen}
            onClick={() => toggleMenu("shape")}
            onKeyDown={(event) => focusFirstFromKeys(event, "shape", shapeMenuRef)}
          >
            <ShapesIcon />
            <span className="overflow-caret" aria-hidden="true" />
          </button>
          {shapeOpen ? (
            <div
              className="overflow-menu shape-menu"
              role="menu"
              aria-label="Add shape"
              ref={shapeMenuRef}
              style={shapeStyle}
              onKeyDown={onMenuKeyDown}
            >
              <p className="overflow-heading">Shapes</p>
              <div className="shape-grid">
                {INSERT_SHAPES.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    role="menuitem"
                    className="shape-item"
                    aria-label={option.label}
                    onClick={() => {
                      closeMenu();
                      onAddShape(option.shape, option.cornerRadius);
                    }}
                  >
                    <ShapeIcon shape={option.shape} rounded={option.rounded} />
                    <span>{option.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {shapeBox ? (
        <div className="ribbon-group" role="group" aria-label="Shape">
          <label className="tool-field">
            <span className="sr">Shape</span>
            <select
              aria-label="Shape"
              disabled={locked}
              value={shapeBox.shape ?? "rect"}
              onChange={(event) => {
                if (isShapeKind(event.target.value)) onShapePatch({ shape: event.target.value });
              }}
            >
              {SHAPE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {SHAPE_LABELS[kind]}
                </option>
              ))}
            </select>
          </label>
          {colorControl}
        </div>
      ) : (
        <div className="ribbon-group" role="group" aria-label="Text">
          <label className="tool-field">
            <span className="sr">Font</span>
            <select
              aria-label="Font"
              disabled={!text || locked}
              value={text?.fontFamily ?? "Visby CF Extra Bold"}
              onChange={(event) => {
                const family = event.target.value;
                const nextFace = uploadedFonts.find(
                  (font) => font.style === "normal" && font.family.toLowerCase() === family.toLowerCase(),
                ) ?? uploadedFonts.find((font) => font.family.toLowerCase() === family.toLowerCase());
                if (nextFace && variableWeightRange(nextFace)) onPatch({ fontFamily: family });
                else onPatch({ fontFamily: family, fontWeight: 400 });
              }}
            >
              {fontOptions.map((family) => (
                <option key={family} value={family}>
                  {family.startsWith("Visby CF") ? family.replace("Visby CF", "Visby") : family}
                </option>
              ))}
            </select>
          </label>
          <label className="tool-field">
            <span className="sr">Font size</span>
            <input
              aria-label="Font size"
              inputMode="numeric"
              disabled={!text || locked}
              value={sizeDraft ?? (text ? String(points) : "")}
              onFocus={() => setSizeDraft(String(points))}
              onChange={(event) => {
                setSizeDraft(event.target.value);
                const next = Number(event.target.value);
                if (Number.isFinite(next) && next >= 8 && next <= slidePoints) onPatch({ fontSize: next / slidePoints });
              }}
              onBlur={(event) => commitSize(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.currentTarget.blur();
              }}
            />
          </label>
          {showWeight ? (
            <label className="tool-field">
              <span className="sr">Font weight</span>
              <select
                aria-label="Font weight"
                disabled={!text || locked}
                value={String(currentWeight)}
                onChange={(event) => onPatch({ fontWeight: Number(event.target.value) })}
              >
                {weightOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label} ({option.value})
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <button
            type="button"
            className={text?.italic ? "tool is-icon is-on" : "tool is-icon"}
            aria-label="Italic"
            title="Italic"
            aria-pressed={Boolean(text?.italic)}
            disabled={!text || locked}
            onClick={() => text && onPatch({ italic: !text.italic })}
          >
            <ItalicIcon />
          </button>
          {colorControl}
          <div className="overflow-wrap" ref={moreRef}>
            <button
              type="button"
              className={moreOpen ? "tool overflow-trigger is-on" : "tool overflow-trigger"}
              aria-label="More text options"
              title="Fit options"
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              disabled={!text || frameLocked}
              onClick={() => toggleMenu("more")}
              onKeyDown={(event) => focusFirstFromKeys(event, "more", moreMenuRef)}
            >
              More
              <span className="overflow-caret" aria-hidden="true" />
            </button>
            {moreOpen ? (
              <div
                className="overflow-menu text-menu"
                role="menu"
                aria-label="More text options"
                ref={moreMenuRef}
                style={moreStyle}
                onKeyDown={onMenuKeyDown}
              >
                <button
                  type="button"
                  role="menuitem"
                  className="overflow-action"
                  disabled={!text || frameLocked}
                  onClick={() => {
                    closeMenu();
                    onFit("width");
                  }}
                >
                  Fit to slide width
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="overflow-action"
                  disabled={!text || frameLocked}
                  onClick={() => {
                    closeMenu();
                    onFit("text");
                  }}
                >
                  Fit text
                </button>
              </div>
            ) : null}
          </div>
        </div>
      )}

      {image ? (
        <div className="ribbon-group" role="group" aria-label="Image">
          <button
            type="button"
            className={box?.fit === "cover" ? "tool is-on" : "tool"}
            aria-pressed={box?.fit === "cover"}
            disabled={!image || frameLocked}
            onClick={() => onImageFit("cover")}
          >
            Scale to slide
          </button>
          <button
            type="button"
            className={box?.fit === "contain" ? "tool is-on" : "tool"}
            aria-pressed={box?.fit === "contain"}
            disabled={!image || frameLocked}
            onClick={() => onImageFit("contain")}
          >
            Keep proportions
          </button>
        </div>
      ) : null}

      <div className="ribbon-group" role="group" aria-label="Alignment">
        <div className="overflow-wrap" ref={alignRef}>
          <button
            type="button"
            className={alignOpen ? "tool overflow-trigger is-on" : "tool overflow-trigger"}
            aria-haspopup="dialog"
            aria-expanded={alignOpen}
            title="Alignment options"
            disabled={!box || locked}
            onClick={() => toggleMenu("align")}
          >
            Align
            <span className="overflow-caret" aria-hidden="true" />
          </button>
          {alignOpen ? (
            <div
              className="overflow-menu align-menu"
              role="dialog"
              aria-label="Alignment options"
              ref={alignMenuRef}
              style={alignStyle}
            >
              <p className="overflow-heading">Align objects to</p>
              <div className="segmented" role="group" aria-label="Align objects to">
                <button
                  type="button"
                  className={alignTarget === "slide" ? "is-on" : ""}
                  aria-pressed={alignTarget === "slide"}
                  disabled={!box || frameLocked}
                  onClick={() => setAlignTarget("slide")}
                >
                  Slide
                </button>
                <button
                  type="button"
                  className={alignTarget === "selection" ? "is-on" : ""}
                  aria-pressed={alignTarget === "selection"}
                  disabled={!box || frameLocked || selectionCount < 2}
                  title={selectionCount < 2 ? "Select two or more objects to align to the selection" : undefined}
                  onClick={() => setAlignTarget("selection")}
                >
                  Selection
                </button>
              </div>
              <p className="overflow-heading">Objects</p>
              <div className="align-grid">
                {ALIGN_EDGES.map(({ edge, label }) => (
                  <button
                    key={edge}
                    type="button"
                    className="align-item"
                    aria-label={`Align ${edge} to ${alignTarget}`}
                    disabled={!box || frameLocked}
                    onClick={() => onAlign(edge, alignTarget)}
                  >
                    <AlignIcon edge={edge} />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
              <p className="overflow-heading">Distribute</p>
              <div className="align-grid is-two">
                {(["horizontal", "vertical"] as const).map((axis) => (
                  <button
                    key={axis}
                    type="button"
                    className="align-item"
                    aria-label={`Distribute ${axis} across ${alignTarget}`}
                    disabled={!canDistribute || frameLocked}
                    onClick={() => onDistribute(axis, alignTarget)}
                  >
                    <DistributeIcon axis={axis} />
                    <span>{axis === "horizontal" ? "Horizontal" : "Vertical"}</span>
                  </button>
                ))}
              </div>
              <div className="overflow-divider" />
              <p className="overflow-heading">Text alignment</p>
              <div className="segmented" role="group" aria-label="Horizontal text alignment">
                {(["left", "center", "right"] as const).map((align) => (
                  <button
                    key={align}
                    type="button"
                    className={text?.align === align ? "is-on" : ""}
                    aria-pressed={text?.align === align}
                    disabled={!text || locked}
                    onClick={() => onPatch({ align })}
                  >
                    {align === "left" ? "Left" : align === "center" ? "Center" : "Right"}
                  </button>
                ))}
              </div>
              <p className="overflow-heading">Vertical alignment</p>
              <div className="segmented" role="group" aria-label="Vertical text alignment">
                {(
                  [
                    ["start", "Top"],
                    ["center", "Middle"],
                    ["end", "Bottom"],
                  ] as const
                ).map(([anchor, label]) => (
                  <button
                    key={anchor}
                    type="button"
                    className={text?.anchor === anchor ? "is-on" : ""}
                    aria-pressed={text?.anchor === anchor}
                    disabled={!text || locked}
                    onClick={() => onPatch({ anchor })}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Fill, roundness, and opacity controls for a selected shape. */
export function ShapeControls({
  box,
  locked,
  slidePoints = SLIDE_POINTS,
  onPatch,
}: {
  box: TextBox;
  locked: boolean;
  slidePoints?: number;
  onPatch: (patch: BoxPatch) => void;
}) {
  const shape = isShapeBox(box) ? box.shape : "rect";
  const color = box.color;
  const validColor = /^#[0-9a-fA-F]{6}$/.test(color) ? color : "#E4C27A";
  const opacity = box.opacity ?? 1;
  const roundness = Math.round((box.cornerRadius ?? 0) * 200);
  const minThickness = Math.max(1, Math.round(LINE_STROKE_MIN_POINTS * (slidePoints / SLIDE_POINTS)));
  const maxThickness = Math.max(minThickness + 1, Math.round(LINE_STROKE_MAX * slidePoints));
  const thickness = Math.max(
    minThickness,
    Math.min(maxThickness, Math.round(clampLineStroke(box.strokeWidth) * slidePoints)),
  );
  return (
    <div className="image-controls shape-controls">
      <div className="image-controls-head">
        <h3>Shape adjustments</h3>
      </div>
      <label className="shape-field">
        <span>Shape</span>
        <select
          aria-label="Shape type"
          disabled={locked}
          value={shape}
          onChange={(event) => {
            if (isShapeKind(event.target.value)) onPatch({ shape: event.target.value });
          }}
        >
          {SHAPE_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {SHAPE_LABELS[kind]}
            </option>
          ))}
        </select>
      </label>
      <div className="shape-fill">
        <span>{shape === "line" ? "Line color" : "Fill"}</span>
        <div className="color-swatches shape-swatches">
          {SWATCHES.map((swatch) => (
            <button
              key={swatch}
              type="button"
              className={color.toLowerCase() === swatch.toLowerCase() ? "swatch is-on" : "swatch"}
              style={{ background: swatch }}
              aria-label={`Fill ${swatch}`}
              aria-pressed={color.toLowerCase() === swatch.toLowerCase()}
              disabled={locked}
              onClick={() => onPatch({ color: swatch })}
            />
          ))}
        </div>
        <label className="color-custom shape-custom">
          <span>Custom</span>
          <input
            className="color-input"
            type="color"
            aria-label="Custom fill color"
            disabled={locked}
            value={validColor}
            onChange={(event) => onPatch({ color: event.target.value })}
          />
          <code>{validColor.toUpperCase()}</code>
        </label>
      </div>
      {shape === "line" ? (
        <label className="image-slider">
          <span>Thickness</span>
          <input
            type="range"
            aria-label="Line thickness"
            min={minThickness}
            max={maxThickness}
            step={1}
            disabled={locked}
            value={thickness}
            onChange={(event) =>
              onPatch({ strokeWidth: Number(event.currentTarget.value) / slidePoints })
            }
          />
          <output>{thickness} pt</output>
        </label>
      ) : null}
      {shape === "rect" ? (
        <label className="image-slider">
          <span>Roundness</span>
          <input
            type="range"
            aria-label="Roundness"
            min={0}
            max={100}
            step={1}
            disabled={locked}
            value={roundness}
            onChange={(event) => onPatch({ cornerRadius: Number(event.currentTarget.value) / 200 })}
          />
          <output>{roundness}%</output>
        </label>
      ) : null}
      <label className="image-slider">
        <span>Opacity</span>
        <input
          type="range"
          aria-label="Opacity"
          min={0}
          max={100}
          step={1}
          disabled={locked}
          value={Math.round(opacity * 100)}
          onChange={(event) => onPatch({ opacity: Number(event.currentTarget.value) / 100 })}
        />
        <output>{Math.round(opacity * 100)}%</output>
      </label>
    </div>
  );
}

function useDismiss(
  open: boolean,
  setOpen: (open: boolean) => void,
  ref: RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      const root = ref.current;
      if (root && document.activeElement instanceof Node && root.contains(document.activeElement)) {
        root.querySelector<HTMLElement>("[aria-haspopup][aria-expanded='true']")?.focus();
      }
      setOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open, ref, setOpen]);
}

function useMenuPosition(
  open: boolean,
  anchorRef: RefObject<HTMLDivElement | null>,
  menuRef: RefObject<HTMLDivElement | null>,
): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties | undefined>(undefined);
  useLayoutEffect(() => {
    if (!open) {
      setStyle(undefined);
      return;
    }
    const update = () => {
      const anchor = anchorRef.current;
      const menu = menuRef.current;
      if (!anchor || !menu) return;
      const trigger = anchor.getBoundingClientRect();
      const rect = menu.getBoundingClientRect();
      const margin = 8;
      const gap = 6;
      let left = trigger.left;
      if (left + rect.width > window.innerWidth - margin) left = trigger.right - rect.width;
      left = Math.max(margin, Math.min(left, window.innerWidth - rect.width - margin));
      let top = trigger.bottom + gap;
      if (top + rect.height > window.innerHeight - margin) {
        const above = trigger.top - rect.height - gap;
        top = above >= margin ? above : Math.max(margin, window.innerHeight - rect.height - margin);
      }
      setStyle({
        position: "fixed",
        left: Math.round(left),
        top: Math.round(top),
        right: "auto",
        bottom: "auto",
        maxHeight: Math.max(120, Math.min(560, window.innerHeight - top - margin)),
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open, anchorRef, menuRef]);
  return style;
}

function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const items = Array.from(
    event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
  );
  if (!items.length) return;
  event.preventDefault();
  const current = items.indexOf(document.activeElement as HTMLButtonElement);
  let next = 0;
  if (event.key === "End") next = items.length - 1;
  else if (event.key === "ArrowDown") next = current < 0 ? 0 : (current + 1) % items.length;
  else if (event.key === "ArrowUp") next = current <= 0 ? items.length - 1 : current - 1;
  items[next]?.focus();
}

function TextBoxIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <path d="M5.2 6.2h5.6M8 6.2v4.2" strokeLinecap="round" />
    </svg>
  );
}

function ImageIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2" y="3" width="12" height="10" rx="1.5" />
      <circle cx="5.6" cy="6.3" r="1" />
      <path d="m2.8 11 3-2.8 2.2 2 1.5-1.4 2.7 2.6" strokeLinejoin="round" />
    </svg>
  );
}

function ItalicIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M7 3h5M4.5 13h5M9.4 3l-2.4 10" strokeLinecap="round" />
    </svg>
  );
}

function ShapesIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="7.5" y="2.5" width="6" height="6" rx="1.2" />
      <circle cx="6" cy="10" r="4" />
    </svg>
  );
}

function ShapeIcon({ shape, rounded = false }: { shape: ShapeKind; rounded?: boolean }) {
  const fill = { fill: "currentColor", stroke: "none" } as const;
  let art;
  if (shape === "ellipse") art = <ellipse cx="9" cy="9" rx="7" ry="6" {...fill} />;
  else if (shape === "triangle") art = <polygon points="9,1.5 16.5,15.5 1.5,15.5" {...fill} />;
  else if (shape === "diamond") art = <polygon points="9,1.5 16.5,9 9,16.5 1.5,9" {...fill} />;
  else if (shape === "arrow") {
    art = <polygon points="1.5,6 9.5,6 9.5,2.5 16.5,9 9.5,15.5 9.5,12 1.5,12" {...fill} />;
  } else if (shape === "line") {
    art = (
      <line
        x1="1.5"
        y1="9"
        x2="16.5"
        y2="9"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
    );
  } else art = <rect x="1.5" y="3.5" width="15" height="11" rx={rounded ? 3.5 : 1.2} {...fill} />;
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      {art}
    </svg>
  );
}

function DistributeIcon({ axis }: { axis: DistributeAxis }) {
  const bars = axis === "horizontal" ? ["M2 3h2.2v10H2z", "M6.9 5h2.2v6H6.9z", "M11.8 3h2.2v10H11.8z"] : ["M3 2h10v2.2H3z", "M5 6.9h6v2.2H5z", "M3 11.8h10v2.2H3z"];
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      {bars.map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function AlignIcon({ edge }: { edge: AlignEdge }) {
  const frames: Record<AlignEdge, { bar: string; box: string }> = {
    left: { bar: "M2 1.5v13", box: "M4 4h9v8H4z" },
    center: { bar: "M8 1.5v13", box: "M3 4h10v8H3z" },
    right: { bar: "M14 1.5v13", box: "M3 4h9v8H3z" },
    top: { bar: "M1.5 2h13", box: "M4 4h8v9H4z" },
    middle: { bar: "M1.5 8h13", box: "M4 3h8v10H4z" },
    bottom: { bar: "M1.5 14h13", box: "M4 3h8v9H4z" },
  };
  const frame = frames[edge];
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d={frame.bar} />
      <path d={frame.box} />
    </svg>
  );
}
