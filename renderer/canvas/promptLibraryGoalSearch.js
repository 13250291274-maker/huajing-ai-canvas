(function (root) {
  "use strict";

  var scenarios = [
    {
      id: "product-poster",
      label: "商品主图 / 海报",
      description: "制作商品主图、海报和卖点图。",
      shortDescription: "制作商品主图、海报和卖点图。",
      categoryIds: ["ecommerce"],
      groupIds: ["ec-main", "ec-product-main", "ec-product-delivery", "ec-layout"]
    },
    {
      id: "background-scene",
      label: "换背景 / 场景图",
      description: "替换背景，制作白底图或带场景的商业照片。",
      shortDescription: "替换背景，制作白底图或带场景的商业照片。",
      categoryIds: ["commercial-photo", "ecommerce"],
      groupIds: ["cp-scene", "ec-material", "ec-product-scenes"]
    },
    {
      id: "packaging-text",
      label: "包装文字保真",
      description: "保留包装、标签文字和版式，减少重绘失真。",
      shortDescription: "保留包装、标签文字和版式。",
      categoryIds: ["ecommerce", "redraw"],
      groupIds: ["ec-product-labels", "ec-product-detail", "rd-layout"]
    },
    {
      id: "reference-style",
      label: "参考图风格改造",
      description: "参考图片的构图和风格，改造当前画面。",
      shortDescription: "参考图片的构图和风格改造。",
      categoryIds: ["redraw", "commercial-photo"],
      groupIds: ["rd-reference", "cp-scene"]
    },
    {
      id: "portrait-retouch",
      label: "人像修图",
      description: "进行自然的人像、皮肤、面部和服饰修饰。",
      shortDescription: "进行自然的人像和皮肤修饰。",
      categoryIds: ["retouch"],
      groupIds: ["rt-skin", "rt-face", "rt-cloth", "rt-light", "rt-color", "rt-camera"]
    },
    {
      id: "expand-quality",
      label: "扩图与画质修复",
      description: "扩展画布比例并修复、提升图像清晰度。",
      shortDescription: "扩展画布比例并修复画质。",
      categoryIds: ["redraw", "retouch"],
      groupIds: ["rd-restore", "rd-local", "rt-camera"]
    }
  ];

  var aliasGroups = [
    {
      aliases: ["商品主图", "海报", "卖点图"],
      terms: ["商品主图", "主图", "卖点图", "卖点", "product poster", "main product image", "selling point"]
    },
    {
      aliases: ["白底图"],
      terms: ["白底图", "白底", "白色背景", "纯白背景", "中性色", "无缝背景", "纯色墙面", "无缝", "white background"]
    },
    {
      aliases: ["换背景", "换底", "背景替换"],
      terms: ["换背景", "换底", "背景替换", "背景", "替换背景", "background", "background replacement"]
    },
    {
      aliases: ["加场景"],
      terms: ["加场景", "场景", "scene", "commercial scene"]
    },
    {
      aliases: ["包装文字别改", "包装文字保留", "标签别动", "文字保真"],
      terms: ["包装文字", "包装", "标签", "文字版式", "文字块", "标题区域", "小字", "字样", "文字内容", "字体", "保真", "package label", "packaging label", "package text", "preserve text", "text preservation"]
    },
    {
      aliases: ["参考图", "照着参考图", "风格改造"],
      terms: ["参考图", "参考", "风格", "迁移", "改造", "reference image", "reference", "style", "style adaptation", "style transformation"]
    },
    {
      aliases: ["人像修图", "修人像"],
      terms: ["人像", "皮肤", "面部", "肤质", "肖像", "portrait retouch", "portrait", "skin retouch", "face retouch", "retouch"]
    },
    {
      aliases: ["磨皮"],
      terms: ["磨皮", "皮肤", "肤质", "面部", "skin retouch", "face retouch"]
    },
    {
      aliases: ["扩图"],
      terms: ["扩图", "扩展画布", "画布", "补边", "补全", "expand", "outpaint", "expand canvas"]
    },
    {
      aliases: ["改比例"],
      terms: ["改比例", "比例", "画布", "透视", "expand canvas"]
    },
    {
      aliases: ["画质修复"],
      terms: ["画质修复", "画质", "清晰", "分辨率", "锐化", "降噪", "restore quality", "image quality", "upscale"]
    },
    {
      aliases: ["变清晰"],
      terms: ["变清晰", "清晰", "分辨率", "锐化", "细节", "make clear", "upscale"]
    }
  ];

  var searchFields = [
    ["title", 100],
    ["desc", 90],
    ["useWhen", 80],
    ["content", 50],
    ["example", 45],
    ["tags", 40],
    ["category", 35]
  ];

  function text(value) {
    if (Array.isArray(value)) return value.join(" ");
    if (value === null || value === undefined) return "";
    return String(value);
  }

  function normalize(value) {
    return text(value).toLocaleLowerCase().replace(/\s+/g, " ").trim();
  }

  function unique(values) {
    var seen = Object.create(null);
    var result = [];
    values.forEach(function (value) {
      var normalized = normalize(value);
      if (normalized && !seen[normalized]) {
        seen[normalized] = true;
        result.push(normalized);
      }
    });
    return result;
  }

  function scenarioFor(id) {
    var normalized = normalize(id);
    if (!normalized || normalized === "all") return null;
    return scenarios.find(function (scenario) {
      return scenario.id === normalized;
    }) || null;
  }

  function matchesScenario(item, scenarioId) {
    if (!item || typeof item !== "object") return false;
    var normalized = normalize(scenarioId);
    if (!normalized || normalized === "all") return true;
    var scenario = scenarioFor(normalized);
    if (!scenario || item.group !== "photo-workflow") return false;

    var categoryMatch = scenario.categoryIds.indexOf(item.photoCategoryId) >= 0
      || scenario.categoryIds.indexOf(item.categoryId) >= 0;
    var groupMatch = !item.photoGroupId || scenario.groupIds.indexOf(item.photoGroupId) >= 0;
    return categoryMatch && groupMatch;
  }

  function queryTerms(query) {
    var normalized = normalize(query);
    if (!normalized) return [];
    var terms = [normalized];
    aliasGroups.forEach(function (group) {
      if (group.aliases.some(function (alias) {
        return normalized.indexOf(normalize(alias)) >= 0;
      })) {
        terms = terms.concat(group.aliases, group.terms);
      }
    });
    return unique(terms);
  }

  function bestFieldScore(item, terms) {
    var best = 0;
    searchFields.forEach(function (field) {
      var value = normalize(item[field[0]]);
      if (!value) return;
      var matched = terms.some(function (term) {
        return value.indexOf(term) >= 0;
      });
      if (matched && field[1] > best) best = field[1];
    });
    return best;
  }

  function searchItems(items, query, scenarioId) {
    if (!Array.isArray(items)) return [];
    var filtered = items.filter(function (item) {
      return !normalize(scenarioId) || normalize(scenarioId) === "all"
        ? true
        : matchesScenario(item, scenarioId);
    });
    var terms = queryTerms(query);
    if (!terms.length) return filtered;

    return filtered.map(function (item, index) {
      return { item: item, score: bestFieldScore(item || {}, terms), index: index };
    }).filter(function (entry) {
      return entry.score > 0;
    }).sort(function (left, right) {
      return right.score - left.score || left.index - right.index;
    }).map(function (entry) {
      return entry.item;
    });
  }

  var api = {
    scenarios: scenarios,
    matchesScenario: matchesScenario,
    searchItems: searchItems
  };

  root.__jsbPromptLibraryGoalSearch = api;
  if (typeof module !== "undefined" && module && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
