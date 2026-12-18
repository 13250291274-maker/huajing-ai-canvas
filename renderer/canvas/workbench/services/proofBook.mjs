import { MAX_PROOF_BYTES, MAX_PROOF_ITEMS, PAGE_WIDTH, PAGE_HEIGHT, pageLayout } from "../domain/proofBook.mjs";

function drawFrame(ctx, { title, code, count, page, total }) {
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, PAGE_WIDTH, PAGE_HEIGHT);
  ctx.fillStyle = "#127362";
  ctx.fillRect(80, 69, 44, 9);
  ctx.font = "bold 23px sans-serif";
  ctx.fillText("选片册     /     " + code, 144, 84);
  ctx.fillStyle = "#142c2a";
  ctx.font = 'bold 54px "Microsoft YaHei", sans-serif';
  ctx.fillText(title.trim() || "作品选片", 78, 162, 1120);
  ctx.textAlign = "right";
  ctx.font = "bold 32px sans-serif";
  ctx.fillText(`共 ${count} 张`, 1520, 160);
  ctx.fillStyle = "#c3d5d0";
  ctx.fillRect(80, 198, 1440, 2);
  ctx.fillRect(80, 2145, 1440, 2);
  ctx.fillStyle = "#455e59";
  ctx.font = "26px sans-serif";
  ctx.fillText(`第 ${page} 页   /   共 ${total} 页`, 1520, 2204);
  ctx.textAlign = "left";
  ctx.fillText(`请回复册号 ${code} 和所选图片编号，请按需要的顺序填写。`, 80, 2204);
}

function drawImage(ctx, bitmap, box, index) {
  const { x, y, width, height } = box;
  ctx.fillStyle = "#f3f5f4";
  ctx.fillRect(x, y, width, height);
  const scale = Math.min(width / bitmap.width, height / bitmap.height);
  const w = bitmap.width * scale, h = bitmap.height * scale;
  ctx.drawImage(bitmap, x + (width - w) / 2, y + (height - h) / 2, w, h);
  ctx.fillStyle = "#142c2a";
  ctx.font = "bold 31px sans-serif";
  ctx.fillText("#" + String(index + 1).padStart(3, "0"), x, y + height + 43);
}

export async function renderProofPages({ document, items, title, code, perPage, read, signal, progress }) {
  if (!items.length || items.length > MAX_PROOF_ITEMS) throw new Error(`一册最多 ${MAX_PROOF_ITEMS} 张，请分组制作。`);
  let boxes = pageLayout(perPage);
  const canvas = document.createElement("canvas");
  canvas.width = PAGE_WIDTH;
  canvas.height = PAGE_HEIGHT;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("当前环境无法绘制选片册。");
  ctx.imageSmoothingQuality = "high";
  const pages = [];
  let size = 0;
  try {
    for (let i = 0; i < items.length; i++) {
      signal.throwIfAborted();
      progress(i + 1, items.length);
      const slot = i % perPage;
      if (!slot) {
        const remaining = items.length - i;
        if (remaining < perPage) boxes = pageLayout(perPage, remaining);
        drawFrame(ctx, { title, code, count: items.length, page: pages.length + 1, total: Math.ceil(items.length / perPage) });
      }
      // Decode serially. Never keep full-size bitmaps for earlier images or pages.
      let bitmap;
      try {
        const blob = await read(items[i]);
        signal.throwIfAborted();
        if (!(blob instanceof Blob) || !blob.size) throw new Error();
        bitmap = await createImageBitmap(blob);
        signal.throwIfAborted();
        drawImage(ctx, bitmap, boxes[slot], i);
      } catch {
        signal.throwIfAborted();
        throw new Error(`第 ${i + 1} 张原图无法读取或解码。请检查原图，编号未重排。`);
      } finally { bitmap?.close(); }
      if (slot === perPage - 1 || i === items.length - 1) {
        const jpeg = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", 0.9));
        if (!jpeg || jpeg.type !== "image/jpeg") throw new Error("页面编码失败。");
        size += jpeg.size;
        if (size > MAX_PROOF_BYTES) throw new Error("选片册超过 32 MiB，请分组制作。");
        pages.push(new Uint8Array(await jpeg.arrayBuffer()));
      }
    }
    return pages;
  } finally { canvas.width = canvas.height = 0; }
}
