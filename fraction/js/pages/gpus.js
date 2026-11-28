// #/gpus : GPU specs, every price row, the cheapest price per GPU and a chart.

import { html, raw, extLink } from "../lib/html.js";
import { fmtRate, fmtNum, fmtInt, DASH } from "../lib/format.js";
import { priceRows, cheapestPrice, medianPrice, pricingKinds, allPriceRows, distinct } from "../lib/catalog.js";
import { renderTable, renderPager, sortRows, paginate, tableState, wireTables } from "../lib/table.js";
import { barChart } from "../lib/charts.js";
import { pageHeader, needsBundle, badge } from "./common.js";

export const title = "GPUs and prices";

function sel(id, key, label, value, options, any = "Any") {
  return html`<div class="field"><label for="${id}">${label}</label><select id="${id}" data-q="${key}">${any !== null ? html`<option value="">${any}</option>` : ""}
${options.map(([v, l]) => html`<option value="${v}"${v === value ? raw(" selected") : ""}>${l}</option>`)}</select></div>`;
}

export function render(state) {
  return needsBundle(state, () => {
    const b = state.bundle;
    const q = state.route.query;
    const kinds = pricingKinds(b);
    const pricing = q.pricing === "any" || kinds.includes(q.pricing) ? q.pricing : "on-demand";
    const gpuRows = b.gpus.map((g) => ({ ...g, cheapest: cheapestPrice(g, pricing), median: medianPrice(g, pricing), nPrices: priceRows(g, pricing).length }));
    const specCols = [
      { key: "name", label: "GPU", render: (g) => html`${g.name}<span class="sub">${g.id}</span>` },
      { key: "vendor", label: "Vendor" },
      { key: "arch", label: "Architecture", render: (g) => g.arch || DASH },
      { key: "vram_gb", label: "Memory (GB)", numeric: true, render: (g) => fmtNum(g.vram_gb, 0) },
      { key: "bf16_tflops_dense", label: "BF16 TFLOPS (dense)", numeric: true, defaultDir: "desc",
        render: (g) => (typeof g.bf16_tflops_dense === "number" ? fmtNum(g.bf16_tflops_dense, 1)
          : html`<span title="${g.spec_notes || "no published dense BF16 figure"}">not published<span aria-hidden="true">†</span></span>`) },
      { key: "fp8_tflops_dense", label: "FP8 TFLOPS", numeric: true, render: (g) => fmtNum(g.fp8_tflops_dense, 1) },
      { key: "mem_bandwidth_tbs", label: "Bandwidth (TB/s)", numeric: true, render: (g) => fmtNum(g.mem_bandwidth_tbs, 2) },
      { key: "cheapest", label: "Cheapest $/GPU-hour", numeric: true, sortValue: (g) => g.cheapest?.usd_per_gpu_hour ?? null,
        render: (g) => (g.cheapest ? html`${fmtRate(g.cheapest.usd_per_gpu_hour)}<span class="sub">${g.cheapest.provider}</span>` : DASH) },
      { key: "median", label: "Median $/GPU-hour", numeric: true, render: (g) => fmtRate(g.median) },
      { key: "nPrices", label: "Prices", numeric: true },
    ];
    const ts = tableState(q, { prefix: "s", sort: "vram_gb" });
    const specs = sortRows(gpuRows, specCols, ts.sort, ts.dir);
    const chartData = gpuRows.filter((g) => g.cheapest).sort((a, b2) => a.cheapest.usd_per_gpu_hour - b2.cheapest.usd_per_gpu_hour)
      .map((g) => ({ label: g.name.replace(/^(NVIDIA|AMD)\s+/, ""), value: g.cheapest.usd_per_gpu_hour, display: `${fmtRate(g.cheapest.usd_per_gpu_hour)} (${g.cheapest.provider})` }));

    let prices = allPriceRows(b);
    if (pricing !== "any") prices = prices.filter((p) => (p.pricing || "on-demand") === pricing);
    if (q.gpu) prices = prices.filter((p) => p.gpu === q.gpu);
    if (q.provider) prices = prices.filter((p) => p.provider === q.provider);
    const priceCols = [
      { key: "provider", label: "Provider" },
      { key: "offering", label: "Offering", render: (p) => p.offering || DASH },
      { key: "sku", label: "SKU", render: (p) => (p.sku ? html`<code>${p.sku}</code>` : DASH) },
      { key: "gpu_name", label: "GPU" },
      { key: "gpus_per_instance", label: "GPUs per instance", numeric: true, render: (p) => fmtNum(p.gpus_per_instance, 0) },
      { key: "usd_per_gpu_hour", label: "$/GPU-hour", numeric: true, render: (p) => fmtRate(p.usd_per_gpu_hour) },
      { key: "usd_per_instance_hour", label: "$/instance-hour", numeric: true, render: (p) => fmtRate(p.usd_per_instance_hour) },
      { key: "pricing", label: "Pricing" },
      { key: "region", label: "Region", render: (p) => p.region || DASH },
      { key: "as_of", label: "As of", render: (p) => p.as_of || DASH },
      { key: "source", label: "Source", sortable: false, render: (p) => (p.source ? extLink(p.source, "source") : DASH) },
      { key: "notes", label: "Notes", sortable: false, className: "wrap notes", render: (p) => p.notes || DASH },
    ];
    const pts = tableState(q, { prefix: "p", sort: "usd_per_gpu_hour", size: 50 });
    const pg = paginate(sortRows(prices, priceCols, pts.sort, pts.dir), pts.page, pts.size);
    const noBf16 = b.gpus.filter((g) => typeof g.bf16_tflops_dense !== "number");
    return String(html`${pageHeader({ title: "GPUs and prices", intro: `${fmtInt(b.gpus.length)} GPUs and ${fmtInt(allPriceRows(b).length)} hourly prices from cloud providers and marketplaces, each with its date and source.` })}
<form class="filters" id="gpus-form" aria-label="Price filters">
${sel("gpus-pricing", "pricing", "Pricing", pricing, [...kinds.map((k) => [k, k]), ["any", "any pricing"]], null)}
${sel("gpus-gpu", "gpu", "GPU (price table)", q.gpu || "", b.gpus.map((g) => [g.id, g.name]))}
${sel("gpus-provider", "provider", "Provider (price table)", q.provider || "", distinct(allPriceRows(b), (p) => p.provider).map((x) => [x, x]))}
</form>
<section aria-labelledby="gpus-specs"><h2 id="gpus-specs">Specs and the cheapest ${pricing === "any" ? "" : `${pricing} `}price</h2>
${renderTable({ id: "gpus-table", caption: `GPU specs with the cheapest and median ${pricing === "any" ? "" : `${pricing} `}price per GPU-hour`, columns: specCols, rows: specs,
      state: ts, rowHeader: "name" })}
${noBf16.length ? html`<p class="meta">† No published dense BF16 figure, so the estimator gives no training time on ${noBf16.map((g) => g.name).join(", ")} (hover for the reason).</p>` : ""}
${chartData.length ? barChart({ id: "gpus-chart", title: `Cheapest ${pricing === "any" ? "" : `${pricing} `}price per GPU-hour`,
      desc: "The lowest listed USD price per GPU-hour for each GPU, with the provider; GPUs without a price for this pricing kind are left out.",
      data: chartData, unit: "USD per GPU-hour", labelWidth: 170 }) : ""}
</section>
<section aria-labelledby="gpus-prices"><h2 id="gpus-prices">Every price row</h2>
${renderTable({ id: "prices-table", caption: "GPU price rows (USD)", columns: priceCols, rows: pg.items, state: pts, rowHeader: "provider", empty: "No price matches." })}
${renderPager({ id: "prices-pager", ...pg, prefix: "p", noun: "prices" })}
${pricing === "any" ? "" : html`<p class="meta">${badge(pricing, "info")} only; choose "any pricing" for spot, reserved and marketplace rows too.</p>`}
</section>`);
  });
}

export function mount(root, state) {
  const form = root.querySelector("#gpus-form");
  if (!form) return null;
  form.addEventListener("submit", (e) => e.preventDefault());
  form.addEventListener("change", (e) => {
    const k = e.target.dataset.q;
    if (k) state.app.setQuery({ [k]: e.target.value || null, ppage: null });
  });
  wireTables(root, state.app);
  return null;
}
