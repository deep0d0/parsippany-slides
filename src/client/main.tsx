import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { Approvals } from "./approvals";
import { Editor } from "./editor";
import { FontsPage } from "./fonts-page";
import { Play } from "./play";
import { Remote } from "./remote";
import { TemplatesPage } from "./templates";
import "./styles.css";

const path = window.location.pathname;

function App() {
  if (path === "/play2" || path.startsWith("/play2/")) return <Play screen={2} />;
  if (path === "/remote2" || path.startsWith("/remote2/")) return <Remote screen={2} />;
  if (path === "/play" || path.startsWith("/play/")) return <Play />;
  if (path === "/remote" || path.startsWith("/remote/")) return <Remote />;
  if (path === "/approvals" || path.startsWith("/approvals/")) return <Approvals />;
  if (path === "/templates" || path.startsWith("/templates/")) return <TemplatesPage />;
  if (path === "/fonts" || path.startsWith("/fonts/")) return <FontsPage />;
  return <Editor />;
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<StrictMode><App /></StrictMode>);
