/**
 * THE WEB PAGE STARTS HERE
 * A link like /g/ABCD2345 opens the page for friends. Everything else opens the app.
 */
import "@fontsource/baloo-2/600.css";
import "@fontsource/baloo-2/800.css";
import "@fontsource/hind/400.css";
import "@fontsource/hind/500.css";
import "@fontsource/hind/600.css";
import "./styles.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { GroupPage } from "./Group";

const code = /^\/g\/([A-Za-z0-9]+)/.exec(location.pathname)?.[1];
createRoot(document.getElementById("root")!).render(code ? <GroupPage code={code} /> : <App />);
