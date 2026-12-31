import { createRoot } from "react-dom/client";
import "maplibre-gl/dist/maplibre-gl.css";
import "./styles.css";
import App from "./App";
import { panelWindow, panelWindowLayer } from "./bus";
import { loadStyles } from "./basemaps";
import { PanelWindow } from "./components/PanelWindow";

// The same page serves the main window and popped-out panels (#panel=sheet|left|right).
const panel = panelWindow();
loadStyles();  // the vector basemaps' styles; maps redraw when they arrive
createRoot(document.getElementById("root")!).render(panel ? <PanelWindow panel={panel} layer={panelWindowLayer()} /> : <App />);
