// Any hash route that does not exist.

import { html } from "../lib/html.js";
import { pageHeader, href, notice } from "./common.js";

export const title = "Not found";

export function render(state) {
  return String(html`${pageHeader({ title: "Page not found" })}${notice("warning", html`<p>There is no page at <code>#${state.route?.path || ""}</code>.</p>
<p><a href="${href("/")}">Go to the overview</a></p>`)}`);
}

// Links only: nothing to wire.
export function mount() {
  return null;
}
