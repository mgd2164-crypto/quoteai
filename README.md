# quoteai.

**Your design. Your quote.** AI-assisted apparel manufacturing quotations. Academic prototype.

## Put it online (about 5 minutes)

1. Unzip `QuoteAI.zip` on your computer.
2. On github.com, click **+** (top right) → **New repository**. Name it `quoteai`, choose **Public**, click **Create repository**.
3. Click the link **uploading an existing file**. Drag in all the files from the unzipped folder (the files, not the folder). Click **Commit changes**.
4. Open **Settings** → **Pages**. Under "Build and deployment" set Source = **Deploy from a branch**, Branch = **main**, folder = **/ (root)**. Click **Save**.
5. Wait 1–3 minutes and refresh. Your address appears at the top: `https://YOUR-USERNAME.github.io/quoteai/`

Opening `index.html` directly from your computer will not work. Use the web address.

## First run: do this before your presentation

1. Use **Chrome or Edge** on your laptop, plugged in, with about 4 GB of free disk space and other tabs closed.
2. Upload your jacket tech pack and click **Analyze Tech Pack**. The first run downloads about 2.2 GB, so use fast Wi-Fi.
3. Check the extracted fields, enter quantity 100, and generate the quote.
4. Repeat on the **same laptop, same browser** you will present with. The model stays cached there (not in private windows, and not if you clear site data).

For the jacket with Buttons, Pleating, Pockets, Medium, Denim, 100 units: **$32.39 per unit, $3,239.00 total**.

## If something goes wrong

| Message or symptom | What to do |
|---|---|
| "WebGPU is unavailable" | Update Chrome/Edge. Check `chrome://gpu` shows WebGPU as hardware accelerated. Otherwise use another computer. |
| Crashes, memory errors, very slow | Close other apps, or choose the **0.8B** model. |
| Download stalls | Reload and try again on a better connection. |
| Changes on GitHub not visible | Wait 2 minutes, then hard refresh (Ctrl/Cmd + Shift + R). |

Record a backup demo video once it works.

## Testing extraction accuracy

1. Before running a document, write down the correct answers yourself.
2. Analyze it, correct the fields to match your written answers, click **Record test result**.
3. After 5–10 documents, click **Download test log (CSV)**.

Field accuracy = sum of all `_match` values ÷ (6 × number of documents). A list field counts as correct only if it matches exactly.
Report this with the model name. Results from the original Qwen2.5-VL-3B prototype do not apply to this model.
Extraction time excludes model loading, which the page shows separately.

## How it works

Upload → page images (plus PDF text) → Qwen3.5 vision-language model in your browser (WebGPU) → JSON →
normalization and validation → human review → manufacturer database → deterministic cost-plus engine → quotation → human approval.

| Layer | Technology |
|---|---|
| Hosting | GitHub Pages (static files) |
| AI model | Qwen3.5-2B (ONNX, 4-bit), optional 0.8B |
| AI runtime | Transformers.js 4.3.2, WebGPU, Web Worker |
| PDF rendering | PDF.js 6.2.108 |
| Pricing and interface | Plain JavaScript, HTML, CSS |

Files: `index.html` (design), `app.js` (workflow), `worker.js` (AI), `logic.js` (database, prompt, normalization, pricing).

## Changes from the Colab prototype

- **Python → JavaScript**, because the AI now runs in the browser. Same database and formulas.
- **Units per roll bug fixed.** Python `100 // 0.8` gives 124, not 125, so the tank top MOQ was 120 instead of 125. This version uses whole centimetres.
- **Money** is calculated in whole cents with half-up rounding (same result as Decimal ROUND_HALF_UP).
- **Prompt** adds `order_quantity_evidence`. A quantity is pre-filled only if the AI quotes text that states it.
- **Fabric blends** without a clear majority, and nylon without spandex, are left for you to choose.

## Limits

- Needs a capable desktop browser. Phones are not supported.
- The model can miss or misread small text and drawing details. Human review is required.
- Documents are processed on your device and not stored. The test log keeps file names and field values in your browser. This has not had a security review: use sample documents only.
- Code libraries load from jsDelivr and model files from Hugging Face, so the first run needs internet. Model files are not pinned to a specific revision.
- All prices are synthetic academic assumptions. Not an Alibaba product.
