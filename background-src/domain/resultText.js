
function compactText(text) {
  return text.replace(/\s+/g, " ").trim();
}
function isImageOnlyAcknowledgement(text) {
  const compact = compactText(text);
  if (!compact || compact.length > 300) return false;
  return /^(?:已按.{0,20}(?:要求|指示).{0,12}(?:处理|修改|生成)?完成|已完成(?:本次)?(?:处理|修改|生成)?|已为你(?:完成|生成|修改|处理)|(?:图片|图像|生成|修改|处理)(?:已)?完成)(?:[：:，,。.!！\s]|$)/.test(compact);
}
function normalizeResultText(text, hasImages, provider) {
  const trimmed = text?.trim() ?? "";
  if (globalThis.__jsbChatOpensPolicy?.isTemporaryProgressText({ provider, text: trimmed })) return "";
  if (!hasImages) return trimmed;
  if (compactText(trimmed).length <= 2 || isImageOnlyAcknowledgement(trimmed)) return "";
  return trimmed;
}


export {
  compactText,
  isImageOnlyAcknowledgement,
  normalizeResultText
};
