import { useCallback, useEffect, useRef, useState } from "react";
import { FONT_FAMILIES, type FontLibrary, type UploadedFont } from "../shared/types";

const EMPTY: FontLibrary = { builtIn: [...FONT_FAMILIES], uploaded: [] };

export function fontFamiliesOf(library: FontLibrary): string[] {
  return [...new Set([...library.builtIn, ...library.uploaded.map((font) => font.family)])];
}

export function useFonts() {
  const [library, setLibrary] = useState<FontLibrary>(EMPTY);
  const fontSignature = useRef<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const response = await fetch("/api/fonts");
      if (!response.ok) return;
      const data = (await response.json()) as FontLibrary;
      if (Array.isArray(data?.builtIn) && Array.isArray(data?.uploaded)) {
        const signature = data.uploaded
          .map((font) => `${font.id}:${font.family}:${font.style}`)
          .sort()
          .join("|");
        if (fontSignature.current !== null && fontSignature.current !== signature) {
          refreshUserFontStyles();
        }
        fontSignature.current = signature;
        setLibrary({ builtIn: data.builtIn, uploaded: data.uploaded });
      }
    } catch {
      // Keep the built-in fonts when the server is not reachable yet.
    }
  }, []);

  useEffect(() => {
    void reload();
    const onFocus = () => void reload();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [reload]);

  return {
    library,
    uploaded: library.uploaded,
    families: fontFamiliesOf(library),
    reload,
  };
}

/** Make the browser reload /api/fonts.css after a font upload or delete. */
export function refreshUserFontStyles(): void {
  for (const link of document.querySelectorAll<HTMLLinkElement>("link[data-user-fonts]")) {
    const url = new URL(link.href, window.location.origin);
    url.searchParams.set("v", String(Date.now()));
    link.href = url.toString();
  }
}

export async function uploadFontFile(
  file: File,
  family: string,
  style: "normal" | "italic",
): Promise<UploadedFont> {
  const query = new URLSearchParams({ family, style, name: file.name });
  const response = await fetch(`/api/fonts?${query.toString()}`, {
    method: "POST",
    headers: { "Content-Type": file.type || "application/octet-stream" },
    body: await file.arrayBuffer(),
  });
  const data = (await response.json().catch(() => null)) as (UploadedFont & { error?: string }) | null;
  if (!response.ok) throw new Error(data?.error || "Could not upload that font.");
  return data as UploadedFont;
}

export async function deleteFontFile(id: string): Promise<void> {
  const response = await fetch(`/api/fonts/${id}`, { method: "DELETE" });
  const data = (await response.json().catch(() => null)) as { error?: string } | null;
  if (!response.ok) throw new Error(data?.error || "Could not delete that font.");
}

export function familyFromFilename(filename: string): string {
  const base = filename
    .replace(/\.[^.]+$/, "")
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const cleaned = base.replace(/(?:\s+(?:variable(?:\s+font)?|vf))+\s*$/i, "").trim();
  return (cleaned || base).slice(0, 60);
}
