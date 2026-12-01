import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(scriptDir, "../../..");
const hooks = fs.readFileSync(path.join(root, "renderer/canvas/canvasHooks.js"), "utf8");
const match = hooks.match(/var PROMPT_LIB_DEFAULTS = (\[[\s\S]*?\]);/);
if (!match) throw new Error("Could not locate the built-in prompt entries in canvasHooks.js");

const defaults = JSON.parse(match[1]);
const tagSource = fs.readFileSync(path.join(root, "renderer/canvas/imageControlPromptTags.js"), "utf8");
const tagContext = {};
vm.runInNewContext(tagSource, tagContext, { timeout: 2_000 });
const tagCategories = tagContext.__jsbImageControlPromptTags?.categories ?? [];
for (const category of tagCategories) {
  for (const group of category.groups ?? []) {
    for (const tag of group.tags ?? []) {
      defaults.push({
        i: `photo-workflow.${category.id}.${group.id}.${tag.id}`,
        g: "photo-workflow",
        cid: category.id,
        c: category.label,
        t: tag.label,
        x: tag.prompt,
        k: ["短语", group.label],
        d: group.label,
      });
    }
  }
}

const goalFor = (entry) => {
  const text = `${entry.c ?? ""} ${entry.cid ?? ""} ${entry.i ?? ""}`.toLowerCase();
  if (["包装", "文字", "标识", "logo", "字体"].some((word) => text.includes(word))) return "text";
  if (["背景", "场景", "环境"].some((word) => text.includes(word))) return "scene";
  if (["参考", "重绘", "改造"].some((word) => text.includes(word))) return "reference";
  if (["人像", "摄影修图", "妆发", "肤质", "character"].some((word) => text.includes(word))) return "portrait";
  if (["扩图", "画质", "清晰", "修复", "锐度"].some((word) => text.includes(word))) return "repair";
  return "product";
};

const rows = [...new Map(defaults.map((entry) => [entry.i ?? entry.id, {
  i: entry.i ?? entry.id,
  c: entry.c ?? entry.cid ?? "其他",
  t: entry.t ?? entry.title ?? "未命名短语",
  x: entry.x ?? entry.prompt ?? "",
  k: entry.k ?? entry.keywords ?? [],
  d: entry.d ?? entry.w ?? entry.usage ?? "",
  goalId: goalFor(entry),
}])).values()];
const output = path.join(scriptDir, "../app/src/main/assets/default-prompts.json");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, `${JSON.stringify(rows)}\n`, "utf8");
console.log(`Exported ${rows.length} built-in prompt entries to ${path.relative(root, output)}`);
