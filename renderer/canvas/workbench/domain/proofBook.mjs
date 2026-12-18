// A proof number refers to a position in the saved list, never to a deduplicated export.
export const MAX_PROOF_ITEMS = 120;
export const MAX_PROOF_BYTES = 32 * 1024 * 1024;
export const PAGE_WIDTH = 1600;
export const PAGE_HEIGHT = 2263;

export async function proofCode(projectId, refs) {
  // Hash ordered identities, excluding names, titles, prompts, dates and layout preferences.
  const identities = refs.map(r => [r.origin, r.origin === "favorite" ? r.id : r.resultId, r.assetId]);
  const bytes = new TextEncoder().encode(JSON.stringify(["proof-v1", projectId, identities]));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 5), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export function parsePicks(text, count) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_PROOF_ITEMS) throw new Error("选片册数量无效。");
  if (typeof text !== "string" || text.length > 2000) throw new Error("回选编号最多 2000 个字符。");
  const parts = text.normalize("NFKC").replace(/\s*[-–—~至]\s*/gu, "-").split(/[\s,、;]+/u).filter(Boolean);
  if (!parts.length) throw new Error("请输入客户选择的编号。");
  const picks = new Set();
  for (const part of parts) {
    const match = /^#?(\d{1,3})(?:-#?(\d{1,3}))?$/.exec(part);
    if (!match) throw new Error("编号格式有误，请用逗号或空格分隔，例如 3、1、5-8。");
    const first = Number(match[1]), last = Number(match[2] || match[1]);
    if (!first || first > count || !last || last > count) throw new Error(`编号应在 1 到 ${count} 之间。`);
    if (first > last) throw new Error("区间的起始编号不能大于结束编号。");
    for (let n = first; n <= last; n++) picks.add(n);
  }
  return [...picks];
}

export function pageLayout(perPage, count = perPage) {
  if (![6, 12].includes(perPage)) throw new Error("每页只能放置 6 或 12 张。");
  if (!Number.isInteger(count) || count < 1 || count > perPage) throw new Error("页内图片数无效。");
  const columns = count <= 2 ? 1 : count <= 6 ? 2 : 3;
  const rows = Math.ceil(count / columns);
  const gutter = 28;
  const width = Math.floor((PAGE_WIDTH - 160 - (columns - 1) * gutter) / columns);
  const step = Math.floor((PAGE_HEIGHT - 360) / rows);
  return Array.from({ length: count }, (_, i) => ({
    x: 80 + (i % columns) * (width + gutter),
    y: 230 + Math.floor(i / columns) * step, width, height: step - 86
  }));
}

// A4 PDF with a single RGB JPEG per page. Only the rendered pixels are embedded.
// Offsets must count encoded bytes, including the binary streams, not JS characters.
export function buildProofPdf(pages) {
  if (!Array.isArray(pages) || !pages.length || pages.length > Math.ceil(MAX_PROOF_ITEMS / 6)) {
    throw new Error("选片册页数无效。");
  }
  const encoder = new TextEncoder();
  const parts = [], offsets = [0];
  let size = 0;
  function add(content) {
    const bytes = typeof content === "string" ? encoder.encode(content) : content;
    size += bytes.byteLength;
    if (size > MAX_PROOF_BYTES) throw new Error("选片册超过 32 MiB，请分组制作。");
    parts.push(bytes);
  }
  function object(body, stream) {
    offsets.push(size);
    add(`${offsets.length - 1} 0 obj\n<< ${body}`);
    if (stream) {
      add(` /Length ${stream.byteLength} >>\nstream\n`);
      add(stream);
      add("\nendstream");
    } else add(" >>");
    add("\nendobj\n");
  }
  add("%PDF-1.4\n%âãÏÓ\n");
  object("/Type /Catalog /Pages 2 0 R");
  const kids = pages.map((_, i) => (3 + i * 3) + " 0 R").join(" ");
  object(`/Type /Pages /Count ${pages.length} /Kids [${kids}]`);
  for (const jpeg of pages) {
    if (!(jpeg instanceof Uint8Array) || jpeg[0] !== 255 || jpeg[1] !== 216
        || jpeg.at(-2) !== 255 || jpeg.at(-1) !== 217) throw new Error("页面编码失败，请重新生成。");
    const id = offsets.length;
    object(`/Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R`);
    object(`/Type /XObject /Subtype /Image /Width ${PAGE_WIDTH} /Height ${PAGE_HEIGHT} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, jpeg);
    object("", encoder.encode("q\n595.28 0 0 841.89 0 0 cm\n/Im Do\nQ"));
  }
  const xref = size;
  add(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (const offset of offsets.slice(1)) add(String(offset).padStart(10, "0") + " 00000 n \n");
  add(`trailer\n<< /Root 1 0 R /Size ${offsets.length} >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}
