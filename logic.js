// QuoteAI business logic: manufacturer database, AI-output normalization, deterministic pricing.
// No AI here. All money is integer cents and fabric is integer centimetres, so rounding is exact.
// All prices are illustrative academic assumptions, not verified industry pricing.

export const PRODUCTS = {            // [fabric cm per garment, base manufacturing cents]
  "Tank top": [80, 200], "T-shirt": [100, 250], "Pants": [180, 400], "Shorts": [90, 280],
  "Dress": [200, 450], "Skirt": [120, 280], "Hoodie": [200, 500], "Jacket": [250, 700],
};
export const FABRICS = { "Cotton": 350, "Polyester": 280, "Nylon/Spandex": 650, "Linen": 550, "Viscose": 400, "Denim": 500 };
export const FEATURES = {
  "Built-in bra": 150, "Pockets": 60, "Zipper": 80, "Buttons": 40, "Contrast binding": 70,
  "Adjustable straps": 50, "Elastic waistband": 60, "Pleating": 100, "Ruffles": 80, "Lining": 150, "Mesh panels": 100,
};
export const CUSTOMIZATIONS = { "Branded label": 30, "Printing": 80, "Embroidery": 150 };
export const COMPLEXITY = { Low: 10, Medium: 12, High: 15 };   // tenths
export const ROLL_CM = 10000;        // 100 m
export const MARKUP_PERMILLE = 1275; // 27.5% markup
export const MAX_QTY = 1000000;

export const PROMPT = `You are QuoteAI, an apparel manufacturing quotation assistant.
Analyze the supplied clothing tech pack page and extract the specifications.
Return only a valid JSON object with exactly these keys:
{"product_type": null, "fabric_composition": null, "order_quantity": null, "order_quantity_evidence": null, "construction_complexity": null, "additional_features": [], "customization": []}
Supported product types: Tank top, T-shirt, Pants, Shorts, Dress, Skirt, Hoodie, Jacket.
Supported fabric categories: Cotton, Polyester, Nylon/Spandex, Linen, Viscose, Denim.
Construction complexity: Low, Medium, High. Estimate it from the construction and visible design details.
Additional features may include: Built-in bra, Pockets, Zipper, Buttons, Contrast binding, Adjustable straps, Elastic waistband, Pleating, Ruffles, Lining, Mesh panels.
Customization may include: Branded label, Printing, Embroidery.
Only list features that are actually drawn or written on the page. Do not invent missing specifications. Use null for missing or uncertain values. Preserve unsupported features and materials in your own words rather than forcing them into a category.
order_quantity is the number of garments the customer is ordering. Garment measurements, sizes and button counts are NOT an order quantity. If you give an order_quantity, copy the exact text that states it into order_quantity_evidence.
Do not calculate prices.`;

// ---------- parsing ----------
export function parseModelJSON(text) {
  const clean = String(text).replace(/<think>[\s\S]*?<\/think>/g, "").replace(/```(?:json)?/gi, "");
  for (let start = clean.indexOf("{"); start !== -1; start = clean.indexOf("{", start + 1)) {
    let depth = 0, inString = false;
    for (let i = start; i < clean.length; i++) {
      const c = clean[i];
      if (inString) { if (c === "\\") i++; else if (c === '"') inString = false; continue; }
      if (c === '"') inString = true;
      else if (c === "{") depth++;
      else if (c === "}" && --depth === 0) {
        try {
          const obj = JSON.parse(clean.slice(start, i + 1).replace(/,\s*([}\]])/g, "$1"));
          const keys = ["product_type", "fabric_composition", "order_quantity", "construction_complexity", "additional_features", "customization"];
          if (keys.some((k) => k in obj)) return obj;
        } catch { /* try the next opening brace */ }
        break;
      }
    }
  }
  throw new Error("The AI did not return valid JSON.");
}

// ---------- normalization ----------
const EMPTY = /^(null|none|n\/?a|unknown|not specified|unspecified|-)?$/i;
const asText = (v) => (v == null ? "" : typeof v === "object" ? Object.values(v).join(" ") : String(v)).trim();
const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(asText).filter((s) => !EMPTY.test(s));

export function normalizeProduct(raw) {
  const s = asText(raw).toLowerCase();
  const rules = [           // order matters: "t-shirt dress" is a dress, "hooded jacket" is a jacket
    [/\bskort/, null], [/\bdress shirt/, null], [/\bdress pants|\bdress trousers/, "Pants"],
    [/\bdress\b/, "Dress"], [/\bskirt\b/, "Skirt"], [/\bjacket\b/, "Jacket"], [/\bhoodie|hooded sweatshirt|hooded pullover/, "Hoodie"],
    [/\bshorts\b/, "Shorts"], [/pants\b|\btrousers?\b|\bjeans\b|\bjoggers?\b|\bleggings?\b/, "Pants"],
    [/\btank\b|\bcamisole\b|\bcami\b/, "Tank top"], [/\bt[\s-]?shirt\b|\btee\b/, "T-shirt"],
  ];
  const hit = rules.find(([re]) => re.test(s));
  return hit ? hit[1] : null;
}

export function normalizeFabric(raw) {
  const original = asText(raw);
  const s = original.toLowerCase();
  const review = [];
  if (EMPTY.test(s)) return { value: null, review };
  const stretch = /spandex|elastane|lycra/.test(s);
  if (/denim/.test(s)) {
    if (stretch || /polyester/.test(s)) review.push(`Fabric blend: ${original}`);
    return { value: "Denim", review };
  }
  if (/nylon|polyamide/.test(s) && stretch) {
    if (/cotton|polyester|linen|viscose|rayon|wool|silk/.test(s)) review.push(`Fabric blend: ${original}`);
    return { value: "Nylon/Spandex", review };
  }
  const families = [["Cotton", /cotton/], ["Polyester", /polyester/], ["Linen", /\blinen\b|\bflax\b/], ["Viscose", /viscose|rayon/]];
  const found = families.filter(([, re]) => re.test(s)).map(([n]) => n);
  const other = /wool|silk|cashmere|leather|modal|tencel|lyocell|acrylic|hemp|bamboo|nylon|polyamide/.test(s) || stretch;
  if (found.length === 1 && !other) return { value: found[0], review };
  // Blend: only accept a family that is clearly the majority; otherwise the manufacturer decides.
  for (const [name, re] of families) {
    const part = s.split(/[,\/+;&]|\band\b/).find((p) => re.test(p) && /\d+\s*%/.test(p));
    if (part && Number(part.match(/(\d+)\s*%/)[1]) > 50) return { value: name, review: [`Fabric blend: ${original}`] };
  }
  return { value: null, review: [`Unsupported or mixed fabric: ${original}`] };
}

const FEATURE_RULES = [
  ["Built-in bra", /built[\s-]?in (shelf )?bra|shelf bra|bra cups?\b|internal bra/],
  ["Pockets", /pocket/],
  ["Zipper", /\bzip/],
  ["Buttons", /button/],
  ["Contrast binding", /contrast.*bind|bind.*contrast/],
  ["Adjustable straps", /adjustable.*strap|strap.*adjust/],
  ["Elastic waistband", /elastic(ated)?[\s-]*waist|waist.*elastic/],
  ["Pleating", /pleat/],
  ["Ruffles", /ruffle|frill/],
  ["Lining", /\blining\b|\blined\b/],
  ["Mesh panels", /\bmesh\b/],
];
const CUSTOM_RULES = [
  ["Branded label", /(brand(ed)?|woven|main|logo|neck)[\s-]*(\w+ )?label/],
  ["Printing", /\bprint(s|ed|ing)?\b|screen[\s-]?print/],
  ["Embroider", /embroider/],
];

export function normalizeDetails(items) {
  const features = new Set(), custom = new Set(), review = new Set(), mapped = [];
  for (const item of items) {
    const s = item.toLowerCase();
    if (/^(no|without)\b/.test(s)) continue;           // "No pockets" must not add pockets
    const f = FEATURE_RULES.filter(([, re]) => re.test(s)).map(([n]) => n);
    const c = CUSTOM_RULES.filter(([, re]) => re.test(s)).map(([n]) => (n === "Embroider" ? "Embroidery" : n));
    f.forEach((n) => features.add(n));
    c.forEach((n) => custom.add(n));
    if (f.length || c.length) mapped.push([item, [...f, ...c].join(", ")]);
    else review.add(item);
  }
  return { features: [...features].sort(), customization: [...custom].sort(), review: [...review], mapped };
}

// A quantity is pre-filled only when the AI can quote text that clearly states an order quantity.
export function checkQuantity(value, evidence) {
  const n = Number(asText(value).replace(/,/g, "").replace(/\s*(units|pcs|pieces|garments)$/i, ""));
  if (!Number.isInteger(n) || n < 1 || n > MAX_QTY) return { value: null, suggestion: null };
  const e = asText(evidence).replace(/,/g, "");
  const ok = new RegExp(`(^|\\D)${n}(\\D|$)`).test(e) && /order|quantity|\bqty\b|\bunits\b/i.test(e)
    && !/button|zip|snap|rivet|stitch|\bcm\b|inch|\bmm\b|\bmoq\b|minimum/i.test(e);
  return ok ? { value: n, suggestion: null, evidence: asText(evidence) } : { value: null, suggestion: n };
}

export function normalizePage(raw) {
  const fabric = normalizeFabric(raw.fabric_composition);
  const details = normalizeDetails([...asList(raw.additional_features), ...asList(raw.customization)]);
  const product = normalizeProduct(raw.product_type);
  const rawProduct = asText(raw.product_type);
  const review = [...fabric.review, ...details.review];
  if (!product && !EMPTY.test(rawProduct)) review.unshift(`Unsupported product type: ${rawProduct}`);
  const qty = checkQuantity(raw.order_quantity, raw.order_quantity_evidence);
  if (qty.suggestion) review.push(`AI read a possible quantity of ${qty.suggestion}, but could not support it. Enter the quantity yourself.`);
  const level = ["Low", "Medium", "High"].find((l) => l.toLowerCase() === asText(raw.construction_complexity).toLowerCase()) ?? null;
  return {
    product_type: product, fabric_composition: fabric.value, order_quantity: qty.value, construction_complexity: level,
    additional_features: details.features, customization: details.customization, manual_review: review, mapped: details.mapped,
  };
}

// Combine per-page results. Disagreements are surfaced, never silently resolved.
export function mergePages(pages) {
  const uniq = (a) => [...new Set(a)];
  const review = pages.flatMap((p) => p.manual_review);
  const pick = (key, label) => {
    const values = uniq(pages.map((p) => p[key]).filter((v) => v != null));
    if (values.length > 1) review.push(`Pages disagree on ${label}: ${values.join(" vs ")}. Please confirm.`);
    return values;
  };
  const product = pick("product_type", "product type"), fabric = pick("fabric_composition", "fabric");
  const qty = pick("order_quantity", "order quantity");
  const levels = pages.map((p) => p.construction_complexity).filter(Boolean);
  return {
    product_type: product[0] ?? null,
    fabric_composition: fabric[0] ?? null,
    order_quantity: qty.length === 1 ? qty[0] : null,
    construction_complexity: ["High", "Medium", "Low"].find((l) => levels.includes(l)) ?? null,
    additional_features: uniq(pages.flatMap((p) => p.additional_features)).sort(),
    customization: uniq(pages.flatMap((p) => p.customization)).sort(),
    manual_review: uniq(review),
    mapped: pages.flatMap((p) => p.mapped),
  };
}

// ---------- pricing ----------
export const money = (cents) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });

export function rollInfo(product) {
  if (!PRODUCTS[product]) return null;
  const unitsPerRoll = Math.floor(ROLL_CM / PRODUCTS[product][0]);
  return { unitsPerRoll, moq: Math.floor(unitsPerRoll / 5) * 5 };
}

export function priceQuote(spec) {
  const errors = [];
  const { product_type: p, fabric_composition: f, construction_complexity: c } = spec;
  const q = Number(spec.order_quantity);
  const manual = Number(spec.manual_cost || 0);
  if (!PRODUCTS[p]) errors.push("Select a product type.");
  if (!FABRICS[f]) errors.push("Select a fabric.");
  if (!COMPLEXITY[c]) errors.push("Select a construction complexity.");
  if (spec.order_quantity === "" || spec.order_quantity == null) errors.push("Enter the order quantity.");
  else if (!Number.isInteger(q) || q < 1 || q > MAX_QTY) errors.push("Order quantity must be a whole number from 1 to 1,000,000.");
  else if (rollInfo(p) && q < rollInfo(p).moq) errors.push(`Order quantity ${q} is below the minimum order quantity of ${rollInfo(p).moq} for ${p}.`);
  if (!Number.isFinite(manual) || manual < 0 || manual > 10000) errors.push("Additional cost must be between $0 and $10,000.");
  if (errors.length) return { errors };

  const [consumptionCm, baseCents] = PRODUCTS[p];
  const { unitsPerRoll, moq } = rollInfo(p);
  const rolls = Math.ceil(q / unitsPerRoll);
  const rollCost = FABRICS[f] * (ROLL_CM / 100);
  const fabricTotal = rolls * rollCost;
  const adjusted = (baseCents * COMPLEXITY[c]) / 10;
  const featureLines = (spec.additional_features || []).filter((n) => FEATURES[n]).map((n) => [n, FEATURES[n]]);
  const customLines = (spec.customization || []).filter((n) => CUSTOMIZATIONS[n]).map((n) => [n, CUSTOMIZATIONS[n]]);
  const sum = (lines) => lines.reduce((t, [, v]) => t + v, 0);
  const featureCost = sum(featureLines), customCost = sum(customLines), manualCents = Math.round(manual * 100);
  const nonFabric = adjusted + featureCost + customCost + manualCents;
  const discountPct = q >= 500 ? 10 : q >= 200 ? 5 : 0;

  // Exact integer fractions of a cent: cost per unit = costNum / q
  const costNum = fabricTotal + nonFabric * q;
  const priceNum = Math.max(costNum * 100000, costNum * MARKUP_PERMILLE * (100 - discountPct));
  const den = q * 100000;
  const unitPrice = Math.floor((2 * priceNum + den) / (2 * den));   // round half up
  const costPerUnit = costNum / q;
  const beforeDiscount = (costPerUnit * MARKUP_PERMILLE) / 1000;

  return {
    errors, product: p, fabric: f, complexity: c, quantity: q, moq, unitsPerRoll, rolls, rollCost, fabricTotal,
    consumptionM: consumptionCm / 100, fabricPerUnit: fabricTotal / q, base: baseCents, complexityAdj: adjusted - baseCents,
    adjusted, featureLines, customLines, featureCost, customCost, manualCost: manualCents, costPerUnit,
    markup: beforeDiscount - costPerUnit, discountPct, discount: (beforeDiscount * discountPct) / 100,
    unitPrice, total: unitPrice * q,
  };
}
