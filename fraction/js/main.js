// Entry point (loaded by index.html as an ES module).
import { App } from "./app.js";

const app = new App(document);
app.start().catch((e) => {
  console.error(e);
  const main = document.getElementById("main");
  if (main) {
    const p = document.createElement("p");
    p.className = "notice notice-error";
    p.setAttribute("role", "alert");
    p.textContent = `The dashboard could not start: ${e && e.message ? e.message : e}`;
    main.replaceChildren(p);
  }
});
