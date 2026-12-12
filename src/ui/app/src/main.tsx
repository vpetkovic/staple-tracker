import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startTheme } from "./lib/theme";
import { preventFocusZoom } from "./lib/no-focus-zoom";
// React Flow's sheet and staple's overrides of it load with the views that draw a canvas
// (styles/graph.css), not with the page.
import "./styles/app.css";

// The theme follows the system (or the person's pick) for the page's life, whatever is on screen.
startTheme();
// A field taking focus must not zoom the page on an iPhone or iPad (lib/no-focus-zoom.ts).
preventFocusZoom();

const root = document.getElementById("root");
if (!root) throw new Error("index.html is missing #root");

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
