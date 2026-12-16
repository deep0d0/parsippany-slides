import { useEffect, useState } from "react";
import { visibleSlides } from "../shared/types";
import { useFonts } from "./fonts";
import { PlayStage } from "./play-stage";
import { ShowControls } from "./show-controls";
import { useRoom } from "./use-room";
import { useHandheld } from "./use-handheld";

export function Play({ screen = 1 }: { screen?: 1 | 2 }) {
  const { state, status, send } = useRoom("play", screen);
  const handheld = useHandheld();
  const { uploaded: uploadedFonts } = useFonts();
  const fontLibraryKey = uploadedFonts.map((font) => font.id).join(",");
  const [fontsReady, setFontsReady] = useState(false);

  const deck = state?.hold && state.heldDeck ? state.heldDeck : state?.deck;
  const index = state?.hold && state.heldDeck ? state.heldIndex : (state?.index ?? 0);
  const slides = deck ? visibleSlides(deck) : [];
  const fontKey = [
    ...new Set(
      slides.flatMap((slide) =>
        slide.boxes
          .filter((box) => box.kind !== "image")
          .map((box) => `${box.italic ? "oblique" : "normal"}:${box.fontFamily}`),
      ),
    ),
  ]
    .sort()
    .join("|");
  const hasState = Boolean(state);

  useEffect(() => {
    document.title = handheld ? (screen === 2 ? "Show 2" : "Show") : screen === 2 ? "Sponsorships 2" : "Sponsorships";
    if (handheld) {
      delete document.body.dataset.view;
      return;
    }
    document.body.dataset.view = "play";
    return () => {
      delete document.body.dataset.view;
    };
  }, [handheld, screen]);

  useEffect(() => {
    if (!hasState) return;
    let cancel = false;
    const requests = fontKey
      ? fontKey.split("|").map((entry) => {
          const at = entry.indexOf(":");
          return { style: entry.slice(0, at), family: entry.slice(at + 1) };
        })
      : [];
    const jobs = [
      document.fonts.load('16px "Visby CF Heavy"'),
      document.fonts.load('16px "Visby CF Extra Bold"'),
      ...requests.map(({ style, family }) =>
        document.fonts.load(`${style} 400 16px "${family}"`),
      ),
    ];
    void Promise.all([
      ...jobs.map((job) => job.catch(() => undefined)),
      document.fonts.ready,
    ]).then(() => {
      if (!cancel) setFontsReady(true);
    });
    return () => {
      cancel = true;
    };
  }, [fontKey, hasState, fontLibraryKey]);

  if (handheld)
    return <ShowControls state={state} status={status} send={send} fontsReady={fontsReady} screen={screen} />;

  return (
    <div className="play">
      {slides.length ? (
        <div className={fontsReady ? "play-frame is-ready" : "play-frame"}>
          <PlayStage slides={slides} index={index} />
        </div>
      ) : state ? (
        <p className="play-empty">No slides in the show</p>
      ) : null}
      {status !== "live" && state ? <p className="play-status">Reconnecting</p> : null}
    </div>
  );
}
