import { useEffect, useRef, useState } from "react";
import { MAX_MEDIA_BYTES, type Slide } from "../shared/types";
import { DeckLibrary } from "./deck-library";
import { DownloadPanel } from "./download-panel";
import { useFonts } from "./fonts";
import { copyBytes } from "./media";
import { importPptx } from "./pptx";

async function send(label: string, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new Error(`${label} did not reach the slide server. Check that it is running and try again.`);
  }
}

export function FileMenu({
  currentId,
  title,
  slides,
}: {
  currentId: string;
  title: string;
  slides: Slide[];
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pickerRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [library, setLibrary] = useState(false);
  const [download, setDownload] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { library: fontLibrary } = useFonts();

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

  const upload = async (file: File) => {
    setBusy("Reading PowerPoint");
    setError(null);
    try {
      const imported = await importPptx(file, fontLibrary);
      const tooLarge = imported.media.find((item) => item.bytes.byteLength > MAX_MEDIA_BYTES);
      if (tooLarge) {
        throw new Error(
          `${tooLarge.name} is larger than the ${MAX_MEDIA_BYTES / 1_000_000} MB image limit.`,
        );
      }
      setBusy("Saving the file");
      const created = await send("The file", "/api/files", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: imported.title }),
      });
      const made = (await created.json()) as { id?: string; error?: string };
      if (!created.ok || !made.id) throw new Error(made.error || "Could not save that file.");
      for (const item of imported.media) {
        const sent = await send(item.name, `/api/files/${made.id}/media/${item.name}`, {
          method: "PUT",
          headers: { "Content-Type": item.mime },
          body: copyBytes(item.bytes),
        });
        if (!sent.ok) {
          const data = (await sent.json()) as { error?: string };
          throw new Error(data.error || `Could not save ${item.name}.`);
        }
      }
      const slides = imported.slides.map((slide) => ({
        ...slide,
        background: slide.background ? `/api/media/${made.id}/${slide.background}` : null,
        boxes: slide.boxes.map((box) => {
          if (box.kind !== "image" || !box.src?.startsWith("/api/media/pending/")) return box;
          const name = box.src.slice("/api/media/pending/".length);
          return { ...box, src: `/api/media/${made.id}/${name}` };
        }),
      }));
      const opened = await send("The imported deck", `/api/files/${made.id}/open`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: imported.title, slides, slidePoints: imported.slidePoints }),
      });
      const data = (await opened.json()) as { error?: string };
      if (!opened.ok) throw new Error(data.error || "Could not open the imported file.");
      setOpen(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not import that PowerPoint file.");
    } finally {
      setBusy(null);
      if (pickerRef.current) pickerRef.current.value = "";
    }
  };

  return (
    <div className="file-nav" ref={rootRef}>
      <button
        type="button"
        className={open ? "tool is-on" : "tool"}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        File
      </button>
      {open ? (
        <div className="menu file-menu" role="menu">
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setError(null);
              setLibrary(true);
            }}
          >
            Open deck library…
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              pickerRef.current?.click();
            }}
          >
            Upload PowerPoint…
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              setError(null);
              setDownload(true);
            }}
          >
            Download slides…
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              window.open("/templates", "_blank", "noopener");
            }}
          >
            Slide templates…
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              window.open("/fonts", "_blank", "noopener");
            }}
          >
            Fonts…
          </button>
        </div>
      ) : null}
      <input
        ref={pickerRef}
        className="sr"
        type="file"
        tabIndex={-1}
        aria-hidden="true"
        accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          if (file) void upload(file);
        }}
      />
      <DeckLibrary open={library} currentId={currentId} onClose={() => setLibrary(false)} />
      {download ? <DownloadPanel slides={slides} title={title} onClose={() => setDownload(false)} /> : null}
      {busy ? (
        <div className="sheet-back" role="status">
          <p className="sheet-busy">{busy}</p>
        </div>
      ) : null}
      {error && !library ? <p className="file-toast">{error}</p> : null}
    </div>
  );
}
