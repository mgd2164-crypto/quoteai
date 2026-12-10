import {
  PRODUCTS, FABRICS, FEATURES, CUSTOMIZATIONS, COMPLEXITY, PROMPT,
  parseModelJSON, normalizePage, mergePages, priceQuote, rollInfo, money,
} from "./logic.js";

const PDFJS = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);   // text only, never HTML from files or AI
  node.append(...kids);
  return node;
};
const notice = (kind, ...kids) => el("div", { className: `notice ${kind}` }, ...kids);
const list = (items) => el("ul", {}, ...items.map((t) => el("li", { textContent: t })));
const SINGLE = ["product_type", "fabric_composition", "construction_complexity"];
const MULTI = { additional_features: FEATURES, customization: CUSTOMIZATIONS };

let state = fresh();
let worker = null;
function fresh() {
  return { step: 1, name: "", pages: [], ai: null, raw: "", meta: null, quote: null, approvedAt: null, busy: false, token: 0 };
}

// ---------- form ----------
for (const [id, options] of [["product_type", PRODUCTS], ["fabric_composition", FABRICS], ["construction_complexity", COMPLEXITY]]) {
  $(id).append(el("option", { value: "", textContent: "Select…" }), ...Object.keys(options).map((o) => el("option", { value: o, textContent: o })));
}
for (const [id, options] of Object.entries(MULTI)) {
  $(id).append(...Object.keys(options).map((o) => el("label", {}, el("input", { type: "checkbox", value: o }), el("span", { textContent: o }))));
}
const checked = (id) => [...$(id).querySelectorAll("input:checked")].map((i) => i.value);
const readSpec = () => ({
  ...Object.fromEntries(SINGLE.map((id) => [id, $(id).value])),
  order_quantity: $("order_quantity").value,
  manual_cost: $("manual_cost").value,
  additional_features: checked("additional_features"),
  customization: checked("customization"),
});
function fillForm(spec) {
  for (const id of SINGLE) $(id).value = spec[id] ?? "";
  $("order_quantity").value = spec.order_quantity ?? "";
  $("manual_cost").value = 0;
  for (const id of Object.keys(MULTI)) $(id).querySelectorAll("input").forEach((i) => (i.checked = spec[id].includes(i.value)));
  updateHint();
}
function updateHint() {
  const info = rollInfo($("product_type").value);
  $("moqhint").textContent = info ? `Minimum order quantity: ${info.moq} (one 100 m roll yields ${info.unitsPerRoll})` : "";
}

// Any edit invalidates the quotation and its approval.
function invalidate() {
  state.quote = null;
  clearApproval();
  $("errors").replaceChildren();
  updateHint();
  renderNav();
}
function clearApproval() {
  state.approvedAt = null;
  document.querySelectorAll(".ack").forEach((c) => (c.checked = false));
  $("approve").disabled = true;
  $("approveform").hidden = false;
  $("approval").replaceChildren();
}
$("s2").querySelector(".card").addEventListener("input", invalidate);

// ---------- navigation ----------
const reachable = (n) => n === 1 || (n === 2 && state.ai) || (n >= 3 && state.quote);
function renderNav() {
  document.querySelectorAll("nav button").forEach((b) => {
    const n = Number(b.dataset.step);
    b.disabled = !reachable(n);
    n === state.step ? b.setAttribute("aria-current", "step") : b.removeAttribute("aria-current");
  });
}
function go(n) {
  if (!reachable(n)) return;
  state.step = n;
  for (let i = 1; i <= 4; i++) $(`s${i}`).hidden = i !== n;
  renderNav();
  window.scrollTo(0, 0);
}
document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => go(Number(b.dataset.step))));

// ---------- upload and preprocessing ----------
function resetDocument() {
  const token = state.token + 1;
  if (state.busy) stopWorker();
  state = { ...fresh(), token };
  for (const id of ["msg", "preview", "preview2", "review", "quote"]) $(id).replaceChildren();
  $("progress").hidden = true;
  $("cancel").hidden = true;
  $("analyze").disabled = true;
  clearApproval();
  renderNav();
}

function toPage(source, width, height, text = "") {
  const scale = Math.min(1, 1280 / Math.max(width, height));
  const canvas = el("canvas", { width: Math.round(width * scale), height: Math.round(height * scale) });
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve({ blob, text, url: canvas.toDataURL("image/jpeg", 0.85) }) : reject(new Error("Could not render the page."))), "image/png"));
}

async function pdfPages(file) {
  const pdfjs = await import(`${PDFJS}pdf.min.mjs`);
  pdfjs.GlobalWorkerOptions.workerSrc = `${PDFJS}pdf.worker.min.mjs`;
  const task = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
  const doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, 4); i++) {
    const page = await doc.getPage(i);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 1600 / Math.max(base.width, base.height) });
    const canvas = el("canvas", { width: Math.round(viewport.width), height: Math.round(viewport.height) });
    await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
    const text = (await page.getTextContent()).items.map((t) => t.str).join(" ").replace(/\s+/g, " ").trim().slice(0, 3000);
    pages.push(await toPage(canvas, canvas.width, canvas.height, text));
  }
  const total = doc.numPages;
  await task.destroy();
  return { pages, total };
}

async function handleFile(file) {
  if (!file) return;
  resetDocument();
  const token = state.token;
  const ext = file.name.split(".").pop().toLowerCase();
  if (!["pdf", "png", "jpg", "jpeg", "webp"].includes(ext)) return $("msg").append(notice("err", "Unsupported file type. Use PDF, PNG, JPG, JPEG or WEBP."));
  if (file.size > 15 * 1024 * 1024) return $("msg").append(notice("err", "This file is larger than 15 MB."));
  try {
    let pages, total = 1;
    if (ext === "pdf") ({ pages, total } = await pdfPages(file));
    else {
      const bitmap = await createImageBitmap(file);
      pages = [await toPage(bitmap, bitmap.width, bitmap.height)];
      bitmap.close();
    }
    if (token !== state.token) return;      // a newer upload replaced this one
    state.pages = pages;
    state.name = file.name;
    for (const id of ["preview", "preview2"]) $(id).replaceChildren(...pages.map((p, i) => el("img", { src: p.url, alt: `Page ${i + 1} of ${file.name}` })));
    $("analyze").disabled = false;
    if (total > 4) $("msg").append(notice("warn", `This PDF has ${total} pages. Only the first 4 will be analyzed.`));
  } catch (err) {
    if (token === state.token) $("msg").append(notice("err", `Could not read this file: ${err.message}`));
  }
}
$("file").onchange = (e) => { handleFile(e.target.files[0]); e.target.value = ""; };
for (const type of ["dragover", "dragleave", "drop"]) {
  $("drop").addEventListener(type, (e) => {
    e.preventDefault();
    $("drop").classList.toggle("over", type === "dragover");
    if (type === "drop") handleFile(e.dataTransfer.files[0]);
  });
}

// ---------- AI inference ----------
function stopWorker() { worker?.terminate(); worker = null; }
function setBusy(busy) {
  state.busy = busy;
  $("analyze").disabled = busy || !state.pages.length;
  $("model").disabled = busy;
  $("cancel").hidden = !busy;
  $("progress").hidden = !busy;
}

function fail(message) {
  setBusy(false);
  stopWorker();
  const friendly = message === "NO_WEBGPU"
    ? "This browser cannot run the AI model (WebGPU is unavailable). Use a current version of Chrome or Edge on a laptop or desktop."
    : `AI analysis failed: ${message}. Try again, or choose the lighter model.`;
  const manual = el("button", { className: "btn ghost", textContent: "Enter specifications manually (no AI)" });
  manual.onclick = () => showResults([], null);
  $("msg").replaceChildren(notice("err", friendly), manual);
}

$("analyze").onclick = () => {
  if (state.busy || !state.pages.length) return;
  $("msg").replaceChildren();
  state.ai = state.meta = null;
  invalidate();
  setBusy(true);
  $("ptext").textContent = "Starting";
  $("pdetail").textContent = "";
  $("pbar").style.width = "0";
  const token = state.token, modelId = $("model").value;
  const started = performance.now();
  let page = "";
  const timer = setInterval(() => {
    if (!state.busy || token !== state.token) return clearInterval(timer);
    if (page) $("pdetail").textContent = `${((performance.now() - started) / 1000).toFixed(0)} s elapsed`;
  }, 500);
  worker ??= new Worker("worker.js", { type: "module" });
  worker.onerror = () => fail("the AI engine could not be loaded. Check your internet connection");
  worker.onmessage = ({ data }) => {
    if (token !== state.token) return;
    if (data.type === "status") {
      $("ptext").textContent = data.text;
      if (data.text.startsWith("Reading")) { page = data.text; $("pbar").style.width = "100%"; }
    } else if (data.type === "download") {
      $("pbar").style.width = `${(100 * data.loaded) / data.total}%`;
      $("pdetail").textContent = `${(data.loaded / 1e9).toFixed(2)} of ${(data.total / 1e9).toFixed(2)} GB (saved in this browser for next time)`;
    } else if (data.type === "token") {
      $("ptext").textContent = `${page} · writing specifications`;
    } else if (data.type === "error") fail(data.message);
    else if (data.type === "done") {
      setBusy(false);
      showResults(data.outputs, { model: modelId.split("/")[1], seconds: data.seconds, loadSeconds: data.loadSeconds });
    }
  };
  worker.postMessage({ modelId, prompt: PROMPT, pages: state.pages.map(({ blob, text }) => ({ blob, text })) });
};
$("cancel").onclick = () => { stopWorker(); setBusy(false); $("msg").replaceChildren(notice("info", "Analysis cancelled.")); };

function showResults(outputs, meta) {
  const parsed = [], failed = [];
  outputs.forEach((text, i) => {
    try { parsed.push(normalizePage(parseModelJSON(text))); } catch { failed.push(i + 1); }
  });
  state.raw = outputs.map((t, i) => `--- Page ${i + 1} ---\n${t}`).join("\n\n");
  if (meta && !parsed.length) {
    $("msg").replaceChildren(notice("err", "The AI answered, but not in a readable format. Nothing was filled in. Please try again."),
      el("details", {}, el("summary", { textContent: "Raw AI output" }), el("pre", { textContent: state.raw })));
    return;
  }
  const result = mergePages(parsed);
  if (failed.length) result.manual_review.push(`The AI could not read page ${failed.join(", ")}. Check it yourself.`);
  state.ai = result;
  state.meta = meta;
  fillForm(result);
  invalidate();
  $("source").textContent = meta
    ? `${state.name} · extracted by ${meta.model} in ${meta.seconds.toFixed(1)} s. Correct anything that is wrong.`
    : `${state.name} · MANUAL ENTRY. No AI extraction was used.`;
  if (meta) $("msg").replaceChildren(notice("ok", `Extraction complete in ${meta.seconds.toFixed(1)} s (model loading: ${meta.loadSeconds.toFixed(1)} s).`));
  $("review").replaceChildren(result.manual_review.length
    ? notice("warn", el("strong", { textContent: "Manufacturer review required" }), list(result.manual_review))
    : notice("info", meta ? "The AI reported no unsupported details. Still check the document yourself." : "Fill in every field from the document."));
  $("raw").textContent = state.raw || "No AI output.";
  $("mapped").textContent = result.mapped.map(([from, to]) => `${from}  →  ${to}`).join("\n") || "Nothing to show.";
  $("logtest").disabled = !meta;
  go(2);
}

// ---------- evaluation log (specification values only, never documents) ----------
const LOG_KEY = "quoteai-tests";
let testLog = [];
try { testLog = JSON.parse(localStorage.getItem(LOG_KEY)) || []; } catch { /* storage unavailable */ }
const showCount = () => ($("logcount").textContent = `${testLog.length} recorded`);
showCount();
$("logtest").onclick = () => {
  if (!state.meta) return;
  const truth = readSpec(), row = { file: state.name, model: state.meta.model, extraction_seconds: state.meta.seconds.toFixed(2) };
  let correct = 0;
  const fields = [...SINGLE, "order_quantity", ...Object.keys(MULTI)];
  for (const f of fields) {
    const ai = [state.ai[f] ?? ""].flat().join("; "), human = [truth[f] ?? ""].flat().sort().join("; ");
    Object.assign(row, { [`${f}_ai`]: ai, [`${f}_verified`]: human, [`${f}_match`]: ai === human ? 1 : 0 });
    correct += ai === human;
  }
  row.fields_correct = `${correct} of ${fields.length}`;
  testLog = [...testLog.filter((r) => !(r.file === row.file && r.model === row.model)), row];
  try { localStorage.setItem(LOG_KEY, JSON.stringify(testLog)); } catch { /* kept for this visit only */ }
  showCount();
};
function download(name, rows) {
  const cell = (v) => `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
  const url = URL.createObjectURL(new Blob([rows.map((r) => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }));
  el("a", { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$("exportlog").onclick = () => {
  if (testLog.length) download("quoteai_test_log.csv", [Object.keys(testLog[0]), ...testLog.map(Object.values)]);
};

// ---------- quotation ----------
function quoteLines(q) {
  const c = (v) => money(v);
  return [
    ["Minimum order quantity", q.moq], ["Order quantity", q.quantity],
    [`Fabric rolls required (100 m, ${q.unitsPerRoll} garments each)`, q.rolls],
    [`${q.fabric} fabric: ${q.rolls} × ${c(q.rollCost)} roll`, c(q.fabricTotal)],
    ["Fabric cost per garment", c(q.fabricPerUnit)], ["Base manufacturing cost", c(q.base)],
    [`Complexity adjustment (${q.complexity})`, c(q.complexityAdj)],
    ...q.featureLines.map(([n, v]) => [`Feature: ${n}`, c(v)]), ["Additional feature costs", c(q.featureCost)],
    ...q.customLines.map(([n, v]) => [`Customization: ${n}`, c(v)]), ["Customization costs", c(q.customCost)],
    ["Manual additional cost", c(q.manualCost)], ["Total manufacturing cost per garment", c(q.costPerUnit)],
    ["Markup (27.5%)", c(q.markup)], [`Volume discount (${q.discountPct}%)`, q.discount ? `−${c(q.discount)}` : c(0)],
    ["Quoted unit price", c(q.unitPrice)], ["Total quotation", c(q.total)],
  ];
}
const stat = (label, value) => el("div", {}, el("small", { textContent: label }), el("strong", { textContent: value }));

$("generate").onclick = () => {
  const q = priceQuote(readSpec());
  if (q.errors.length) return $("errors").replaceChildren(notice("err", list(q.errors)));
  $("errors").replaceChildren();
  clearApproval();
  state.quote = q;
  const rows = quoteLines(q).map(([k, v]) => el("tr", { className: /^(Total|Quoted)/.test(k) ? "sum" : "" }, el("td", { textContent: k }), el("td", { textContent: v })));
  const flags = state.ai.manual_review;
  $("qsub").textContent = `${q.product} · ${q.fabric} · ${q.complexity} complexity · ${state.name}`;
  $("quote").replaceChildren(
    el("div", { className: "hero" }, stat("Quoted unit price", money(q.unitPrice)), stat("Total quotation", money(q.total))),
    el("div", { className: "stats" }, stat("Order quantity", q.quantity), stat("Minimum order", q.moq), stat("Fabric rolls", q.rolls)),
    el("div", { className: "card" }, el("h2", { textContent: "Itemized breakdown" }), el("table", {}, el("tbody", {}, ...rows))),
    ...(flags.length ? [notice("warn", el("strong", { textContent: "Details flagged for manufacturer review" }), list(flags))] : []),
    notice("info", "Shipping, tariffs and taxes are excluded. Prices in USD are illustrative academic assumptions."),
  );
  go(3);
};
$("csv").onclick = () => download("quoteai_quotation.csv", [["Item", "Value"], ["Product", state.quote.product], ["Fabric", state.quote.fabric],
  ...quoteLines(state.quote), ["Status", state.approvedAt ? "Approved (prototype)" : "Not approved"], ["Note", "Excludes shipping, tariffs and taxes"]]);
$("print").onclick = () => window.print();
$("toapprove").onclick = () => go(4);

// ---------- approval ----------
const acks = [...document.querySelectorAll(".ack")];
acks.forEach((c) => (c.onchange = () => ($("approve").disabled = !acks.every((a) => a.checked))));
$("approve").onclick = () => {
  const q = state.quote;
  if (!q || !acks.every((a) => a.checked)) return;
  state.approvedAt = new Date();
  $("approveform").hidden = true;
  $("approval").replaceChildren(el("div", { className: "card approved" },
    el("h2", { textContent: "QUOTATION APPROVED — PROTOTYPE" }),
    el("table", {}, el("tbody", {}, ...[["Product", q.product], ["Quantity", q.quantity], ["Unit price", money(q.unitPrice)], ["Total", money(q.total)], ["Approved", state.approvedAt.toLocaleString()]]
      .map(([k, v]) => el("tr", {}, el("td", { textContent: k }), el("td", { textContent: v }))))),
    el("p", { textContent: "This is a simulated manufacturer approval for an academic prototype. It does not send a purchase order or create a legally binding manufacturing contract." })));
};

go(1);
