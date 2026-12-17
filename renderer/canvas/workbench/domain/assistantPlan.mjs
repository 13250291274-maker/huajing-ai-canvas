export const RATIOS = ["auto", "1:1", "3:4", "4:5", "9:16", "16:9", "4:3", "5:4", "2:3", "3:2", "21:9"];
export const PROVIDERS = { gemini: "Gemini", chatgpt: "ChatGPT", chatopens: "ChatOpens", chatopensWork: "GPT 工作", geminiMirror: "Gemini 镜像" };
export const MAX_SHOTS = 20;
const GUIDE = "以所附原图为准，保留商品外形、结构、颜色、标识和包装文字，不改变商标，不虚构参数。";
const TYPES = {
  主图: ["1:1", "主体完整居中，突出轮廓和材质，边缘干净"],
  白底: ["1:1", "纯白背景，自然接触阴影，不添加其他物品"],
  场景: ["1:1", "展示真实使用环境，主体清晰，保持透视和光向一致"],
  细节: ["1:1", "拍摄真实局部结构和纹理，避免过度锐化"],
  卖点: ["3:4", "围绕已有卖点构图，保留排版留白，不生成文案"],
  竖版: ["3:4", "竖版宣传海报，留出标题空间，主体完整"],
  横版: ["16:9", "横向广告构图，商品居右，左侧保留文案空间"],
  详情页: ["3:4", "一屏一个视觉重点，突出材质、工艺或用途"]
};
const ANGLES = ["正面柔光", "侧前方 45°", "俯拍构图", "低角度轮廓光", "侧面自然光", "近景微距"];
const CN = "零一二三四五六七八九";
function count(raw) {
  if (/^\d+$/.test(raw)) return Number(raw);
  const [a,b] = raw.replaceAll("两","二").split("十");
  return b === undefined ? CN.indexOf(a) : (a ? CN.indexOf(a) : 1) * 10 + (b ? CN.indexOf(b) : 0);
}
export function validateShots(shots) {
  if (!Array.isArray(shots) || !shots.length || shots.length > MAX_SHOTS) throw Error("每次可确认 1 到 20 个镜头，请分批处理。");
  return shots.map((row, i) => {
    if (!row || typeof row.prompt !== "string" || !row.prompt.trim() || row.prompt.length > 4000 ||
        /\{\{[^{}]+\}\}/.test(row.prompt)) throw Error(`请检查第 ${i+1} 条提示词，补齐变量并控制在 4000 字内。`);
    if (!RATIOS.includes(row.ratio)) throw Error(`第 ${i+1} 条的画幅暂不支持。`);
    return { title: (typeof row.title === "string" && row.title.trim() || `镜头 ${i+1}`).slice(0,60),
      prompt: row.prompt.trim(), ratio: row.ratio };
  });
}
export function localPlan(brief, hasReference = false, suite = false) {
  const text = brief.trim();
  if (!text || text.length > 1500) throw Error("请用 1 到 1500 个字描述商品与需求。");
  const parts = text.split(/[，,。；;\n]|再(?:做|制作|生成)?|以及/).filter(Boolean);
  const requests = [];
  const quantity = /([0-9]+|[一二两三四五六七八九十]{1,3})\s*[张幅个款]/g;
  for (const part of parts) {
    const found = [...part.matchAll(quantity)];
    for (let i=0; i<found.length; i++) {
      const m=found[i], tail = part.slice(m.index+m[0].length,found[i+1]?.index);
      const desc = tail.trim() || part.slice(0,m.index);
      const type = desc.match(/白底|场景|细节|卖点|竖版|横版|详情页|主图/)?.[0] || "主图";
      requests.push({ type, n:count(m[1]), ratio:desc.match(/\d{1,2}:\d{1,2}/)?.[0] });
    }
  }
  if (suite) {
    requests.length = 0;
    for (const type of ["白底","场景","细节","卖点","竖版"]) requests.push({type,n:type==="场景"?2:1});
  }
  if (!requests.length) {
    const types = Object.keys(TYPES).filter(t => text.includes(t));
    for (const type of types.length ? types : ["主图","场景","细节"]) requests.push({type,n:1});
  }
  if (requests.some(x => x.n <= 0) || requests.reduce((n,x)=>n+x.n,0)>MAX_SHOTS) throw Error("请将一次任务控制在 1 到 20 个镜头。");
  const subject = text.replace(quantity, "").replace(/(?:生成|制作|再做|再制作|再生成|帮我|不同|一套)/g,"")
    .replace(/[，,。；;]+/g, "，").replace(/^，|，$/g,"");
  return validateShots(requests.flatMap(({type,n,ratio})=>Array.from({length:n},(_,i)=>{
    const title = type + (n>1 ? " " + (i+1) : "");
    const angle = ANGLES[i%ANGLES.length];
    return {title,ratio:ratio || TYPES[type][0],
      prompt:`单张商品摄影。设计背景：${subject || text}。本张仅制作${title}，${TYPES[type][1]}，${angle}。${hasReference ? GUIDE : ""}不要拼图。`};
  })));
}

export function planningPrompt(brief, hasReference) {
  if (!brief.trim() || brief.length>1500) throw Error("请填写不超过 1500 字的设计需求。");
  return [
    "你是电商视觉策划。只输出 JSON，不要生图。分析商品特征、材质与保真要点，按需求拆解独立的单图镜头。",
    hasReference ? GUIDE : "没有参考图，仅按文字设计。",
    '返回格式 {"analysis":"简短说明","shots":[{"title":"镜头名称","ratio":"1:1","prompt":"完整独立的中文生图指令"}]}。',
    "镜头总数 1 至 20，尊重用户指定数量。画幅可用 " + RATIOS.join("、") + "。勿臆造规格和卖点，不添加执行命令。",
    "设计需求：" + brief.trim()
  ].join("\n");
}
export function parsePlanReply(text) {
  if (typeof text !== "string" || text.length > 100000) throw Error("策划回复过长或为空。");
  let data;
  try { data = JSON.parse(text.slice(text.indexOf("{"),text.lastIndexOf("}")+1)); }
  catch { throw Error("未能识别方案格式。可打开策划画布检查原文，或改用本地拆解。"); }
  return {analysis:typeof data.analysis==="string" ? data.analysis.slice(0,1200) : "",shots:validateShots(data.shots)};
}
export const REVIEW_PROMPT = "仅返回中文核对意见，不要生图。图1是原商品，图2是候选成片。逐项核对外形、颜色、Logo、包装文字和配件。指出具体差异与无法辨认的部分，勿猜测。最后给出修图建议，限300字。";
