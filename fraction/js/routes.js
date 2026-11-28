// Hash routes and the navigation menu.

import * as overview from "./pages/overview.js";
import * as models from "./pages/models.js";
import * as model from "./pages/model.js";
import * as frontier from "./pages/frontier.js";
import * as gpus from "./pages/gpus.js";
import * as managed from "./pages/managed.js";
import * as cost from "./pages/cost.js";
import * as recommend from "./pages/recommend.js";
import * as evidence from "./pages/evidence.js";
import * as onboard from "./pages/onboard.js";
import * as projects from "./pages/projects.js";
import * as project from "./pages/project.js";
import * as job from "./pages/job.js";
import * as updates from "./pages/updates.js";
import * as settings from "./pages/settings.js";
import * as notfound from "./pages/notfound.js";

export const ROUTES = [
  { pattern: "/", page: overview, nav: "overview" },
  { pattern: "/models", page: models, nav: "models" },
  { pattern: "/models/:id", page: model, nav: "models" },
  { pattern: "/frontier", page: frontier, nav: "frontier" },
  { pattern: "/gpus", page: gpus, nav: "gpus" },
  { pattern: "/managed", page: managed, nav: "managed" },
  { pattern: "/cost", page: cost, nav: "cost" },
  { pattern: "/recommend", page: recommend, nav: "recommend" },
  { pattern: "/evidence", page: evidence, nav: "evidence" },
  { pattern: "/onboard", page: onboard, nav: "onboard" },
  { pattern: "/projects", page: projects, nav: "projects", backend: true },
  { pattern: "/projects/:id", page: project, nav: "projects", backend: true },
  { pattern: "/jobs/:id", page: job, nav: "projects", backend: true },
  { pattern: "/updates", page: updates, nav: "updates" },
  { pattern: "/updates/runs/:id", page: updates, nav: "updates" },
  { pattern: "/settings", page: settings, nav: "settings" },
];

export const NOT_FOUND = { pattern: "*", page: notfound, nav: null };

export const NAV = [
  { id: "overview", label: "Overview", path: "/" },
  { id: "models", label: "Models", path: "/models", group: "Explore" },
  { id: "frontier", label: "Frontier", path: "/frontier", group: "Explore" },
  { id: "gpus", label: "GPUs", path: "/gpus", group: "Explore" },
  { id: "managed", label: "Managed", path: "/managed", group: "Explore" },
  { id: "evidence", label: "Evidence", path: "/evidence", group: "Explore" },
  { id: "cost", label: "Cost", path: "/cost", group: "Plan" },
  { id: "recommend", label: "Pick a model", path: "/recommend", group: "Plan" },
  { id: "onboard", label: "Onboard", path: "/onboard", group: "Plan" },
  { id: "projects", label: "Projects", path: "/projects", group: "Platform", backend: true },
  { id: "updates", label: "Data updates", path: "/updates", group: "Platform" },
  { id: "settings", label: "Settings", path: "/settings" },
];

// Sample paths for every route (used by the tests and the docs).
export const EXAMPLE_PATHS = ["/", "/models", "/models/qwen3.5-4b", "/frontier", "/gpus", "/managed", "/cost", "/recommend", "/evidence", "/onboard",
  "/projects", "/projects/prj_0123456789abcdef", "/jobs/job_0123456789abcdef", "/updates", "/updates/runs/rf_0123456789abcdef", "/settings"];
