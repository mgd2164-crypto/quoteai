// Runs the vision-language model on this device (WebGPU), off the main thread so the page stays responsive.
import {
  AutoProcessor, Qwen3_5ForConditionalGeneration, RawImage, TextStreamer,
} from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

let loadedId = null, processor = null, model = null;

async function load(modelId) {
  if (loadedId === modelId) return;                 // never reload between documents
  if (!navigator.gpu) throw new Error("NO_WEBGPU");
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("NO_WEBGPU");
  if (model) { await model.dispose(); model = null; loadedId = null; }

  const files = new Map();
  const progress_callback = (p) => {
    if (p.status !== "progress" || !p.total) return;
    files.set(p.file, [p.loaded, p.total]);
    let loaded = 0, total = 0;
    for (const [l, t] of files.values()) { loaded += l; total += t; }
    self.postMessage({ type: "download", loaded, total });
  };

  processor = await AutoProcessor.from_pretrained(modelId, { progress_callback });
  model = await Qwen3_5ForConditionalGeneration.from_pretrained(modelId, {
    dtype: {
      embed_tokens: "q4",
      vision_encoder: adapter.features.has("shader-f16") ? "fp16" : "q4",
      decoder_model_merged: "q4",
    },
    device: "webgpu",
    progress_callback,
  });
  loadedId = modelId;
}

// Large downloads can drop part-way. Files that finished are cached, so a retry only fetches the rest.
async function loadWithRetry(modelId, attempts = 4) {
  for (let i = 1; ; i++) {
    try {
      return await load(modelId);
    } catch (err) {
      const message = String(err?.message || err);
      if (i >= attempts || !/network|fetch|connection|ERR_/i.test(message)) throw err;
      self.postMessage({ type: "status", text: `Connection dropped. Retrying (${i} of ${attempts - 1})` });
      await new Promise((resolve) => setTimeout(resolve, 3000 * i));
    }
  }
}

// One page per inference: lower memory use, and avoids multi-image preprocessing problems.
async function readPage(page, prompt) {
  const image = await RawImage.fromBlob(page.blob);
  const text = page.text
    ? `${prompt}\n\nText layer of this page (use it together with the image):\n${page.text}`
    : prompt;
  const conversation = [{ role: "user", content: [{ type: "image" }, { type: "text", text }] }];
  const chat = processor.apply_chat_template(conversation, { add_generation_prompt: true, enable_thinking: false });
  const inputs = await processor(chat, image);
  let tokens = 0;
  const streamer = new TextStreamer(processor.tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: () => {},
    token_callback_function: () => self.postMessage({ type: "token", count: ++tokens }),
  });
  const outputs = await model.generate({ ...inputs, max_new_tokens: 600, do_sample: false, streamer });
  return processor.batch_decode(outputs.slice(null, [inputs.input_ids.dims.at(-1), null]), { skip_special_tokens: true })[0];
}

self.onmessage = async ({ data }) => {
  try {
    const t0 = performance.now();
    self.postMessage({ type: "status", text: "Loading the AI model" });
    await loadWithRetry(data.modelId);
    const loadSeconds = (performance.now() - t0) / 1000;
    const t1 = performance.now();
    const outputs = [];
    for (let i = 0; i < data.pages.length; i++) {
      self.postMessage({ type: "status", text: `Reading page ${i + 1} of ${data.pages.length}` });
      outputs.push(await readPage(data.pages[i], data.prompt));
    }
    self.postMessage({ type: "done", outputs, loadSeconds, seconds: (performance.now() - t1) / 1000 });
  } catch (err) {
    self.postMessage({ type: "error", message: String(err?.message || err) });
  }
};
