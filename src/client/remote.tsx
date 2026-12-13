import { useEffect } from "react";
import { ShowControls } from "./show-controls";
import { useRoom } from "./use-room";

export function Remote({ screen = 1 }: { screen?: 1 | 2 }) {
  const { state, status, send } = useRoom("remote", screen);

  useEffect(() => {
    document.title = screen === 2 ? "Show 2" : "Show";
  }, [screen]);

  return <ShowControls state={state} status={status} send={send} screen={screen} />;
}
