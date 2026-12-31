import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { loadStyles } from "./map/basemaps";

// the vector basemaps' styles first (kept for the next visit), at most a few seconds
loadStyles().finally(() => createRoot(document.getElementById("root")!).render(<App />));
