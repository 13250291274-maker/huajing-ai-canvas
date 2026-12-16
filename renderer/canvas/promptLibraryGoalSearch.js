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
    if (!scenario) return false;
    if (item.group !== "photo-workflow") {
      if (item.photoGroupId || item.photoCategoryId) return false;
      return (["practical","custom","recipe"].includes(item.group) || /^usr[.]/.test(item.id))
        && goalTests[scenario.id].test(fields(item).body);
    }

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

  // Index by the actual row. Replacing the library releases the old index. In-place edits invalidate the row.
  var indexCache=new WeakMap();
  function fields(item) {
    var values=searchFields.map(function(f){return text(item[f[0]]);});
    var old=indexCache.get(item);
    if (old && old.values.every(function(v,i){return v===values[i];})) return old;
    var entry={values:values,body:normalize(values.join(" ")),title:normalize(item.title)};
    indexCache.set(item,entry);
    return entry;
  }
  var families=[
    ["白底","白底图","白色背景","纯白背景","white background"],
    ["灰背景","灰色背景","灰底","grey background","gray background"],
    ["透明背景","透明png","透明底","去背","抠图","transparent background"],
    ["换背景","只换背景","替换背景","更换背景","换底","replace background"],
    ["保留logo","保留商标","商标保真","不改logo","保留原商标","keep logo"],
    ["不改文字","保留文字","文字保真","保留包装文字","文字不变"],
    ["耳机","耳麦","headphones","earphones","earbuds"],
    ["球鞋","鞋子","鞋类","运动鞋","sneakers","shoes"],
    ["保持原脸","保留原脸","身份一致","脸部不变"],
    ["保留皮肤纹理","保留毛孔","自然肤质","保留肤质"],
    ["不要上色","不上色","不着色","保留原始色彩"],
    ["不改颜色","不要改颜色","保留原色","颜色不变"],
    ["去反光","消除反光","控制反光","消除眩光"],
    ["换衣","换装","服装替换","试穿"],["扩图","扩展画布","outpaint"]
  ];
  function tokenize(q){
    var normalized=normalize(q).replace(/(保留|不改)\s+(logo|商标)/g,"$1$2");
    var parts=normalized.match(/"[^"]+"|“[^”]+”|white background|gr[ea]y background|keep logo|replace background|transparent background|[^\s,，。；;]+/gu)||[];
    return unique(parts.map(function(p){return p.replace(/^["“]|["”]$/g,"");})).slice(0,30);
  }
  function variants(t){return families.find(function(row){return row.includes(t);})||[t];}
  function contains(body,t){
    return variants(t).some(function(v){return body.includes(v);});
  }
  function missing(item,query){
    return tokenize(query).filter(function(t){return !contains(fields(item).body,t);});
  }
  var goalTests={
    "product-poster":/主图|海报|卖点|详情页|商品图/,
    "background-scene":/场景|白底|背景|换底|抠图|去背/,
    "packaging-text":/文字|包装|商标|标签|logo/,
    "reference-style":/风格|参考图|布光|迁移/,
    "portrait-retouch":/人像|皮肤|换装|换衣|磨皮/,
    "expand-quality":/画质|扩图|扩展画布|清晰|修复/
  };
  // Reusable instructions, composed locally. A suggested combination is never inserted into saved favorites on its own.
  var rules=[
    [/分镜|脚本|镜头表/,"按镜头顺序输出分镜文案。逐镜写明景别、动作、时长和转场，固定角色五官、服装与道具。","text"],
    [/故事|剧本|文案创作/,"只输出成稿文字。让每个指定角色都参与同一件事，保留人物特征，写出起因、转折和结局，严格遵守字数上限。","text"],
    [/图\s*\d+.*图\s*\d+/,"分别读取图号后的用途，逐图对应。产品图只确定主体造型，布光图只取光向和阴影，场景图只取环境与透视。不得交换各图职责。"],
    [/旧照|老照|修复|破损/,"修复划痕和破损区域，延续相邻纹理与原有颗粒，保持人物身份、构图与原始色彩。"],
    [/扩图|横.*竖|竖.*横|扩展画布|outpaint/,"按目标画幅向外扩图，横转竖时仅向上下延展背景。保持主体比例和位置，不裁主体。"],
    [/人像|肤质|皮肤|磨皮/,"仅减淡暂时性瑕疵，保留皮肤纹理、毛孔和原本光影，避免过度磨皮。"],
    [/换衣|换装|试穿|服装替换/,"只替换服装，保持原脸、发型、姿态和身份特征。按身形调整衣褶，检查手指与衣领遮挡。"],
    [/保留.*(?:字|标签)|不改.*字|文字保真|包装|罐身/,"锁定原包装文字、标签排版、字号与间距，逐字保真。不得重绘罐身、补字或改写标识。"],
    [/保留.*(?:logo|商标)|不改.*logo|keep logo/,"保留原商标和 LOGO 的位置、大小、字体与色彩。"],
    [/不.*(?:改色|改颜色)|保留原色|颜色不变/,"以输入图为颜色基准，锁定商品颜色，不调整色相、饱和度或色温。"],
    [/换背景|替换背景|更换背景|换底|replace background/,"只换背景，保留商品轮廓、结构和原色。依据原图视角重建环境与接触阴影。"],
    [/灰(?:色)?背景|灰底|gr[ae]y background/,"使用灰色背景，区分主体本色与背景色。"],
    [/白底|白色背景|white background/,"置于纯白背景，保留自然接触阴影。检查轮廓边缘，无灰边或多余道具。"],
    [/透明(?:png|底|背景)|抠图|去背|transparent background/,"精细抠图，沿发丝和毛发边缘保留半透明细节，去除溢色，输出透明背景 PNG。"],
    [/玻璃|反光|眩光/,"保留瓶身材质、折射和自然高光，控制反光，移除遮挡产品的眩光。"],
    [/黑金|奢华|高级感/,"按指定配色建立明暗层次，使用克制的轮廓光与局部高光呈现商业质感。"],
    [/详情页|细节图/,"按商品全貌、结构特写、细节展示和使用场景布局详情页，统一比例与间距，不编造规格。"],
    [/主图|留白|卖点/,"主图中产品完整居中偏左，在右侧留出约三分之一作为卖点文案区，避免遮挡主体。"]
  ];
  function compose(query,scenarioId){
    var raw=text(query).trim(),q=normalize(query);
    if (!q || q.length>500 || !(tokenize(q).length>1 || /文字|标签|修复|图[0-9]/.test(q)))return null;
    var positive=q.replace(/(?:不要|无需|避免|禁止|不加|不用|排除|别)(?:使用)?(?:白底图?|白色背景|灰色?背景|透明背景|换背景|抠图|上色|磨皮|改色)/g,"");
    var hits=rules.filter(function(rule){return rule[0].test(positive);});
    if(!hits.length)return null;
    var prose=hits.find(function(r){return r[2]==="text";});
    var goal=prose?"文字创作":/人像|换衣|修复|扩图|横.*竖|抠图|毛发|分镜/.test(q)?"图片处理":"商品摄影";
    var lead=goal==="商品摄影"?"以指定商品为主体，保持产品结构、比例与细节。":"";
    var content=["任务要求："+raw,lead,...(prose?[prose]:hits).map(function(r){return r[1];})].filter(Boolean).join("\n");
    var item={id:"adhoc",group:"practical",category:"建议组合",title:goal+" · "+raw.slice(0,42),
      content:content,desc:content.split("\n").slice(1).join(" "),tags:["组合建议",prose?"对话":"图像"],strength:"core",polarity:"positive",suggestion:true};
    return matchesScenario(item,scenarioId)?item:null;
  }
  function rank(item,tokens){
    var f=fields(item),s=0,n=0;
    for(var t of tokens){
      if(!contains(f.body,t))continue;
      var hard=/^(不|别|只|保留|保持|锁定|禁止|图\d)/.test(t);
      var broad=families.slice(0,4).some(function(group){return group.includes(t);});
      s+=(hard?155:(broad?80:120))+(contains(f.title,t)?20:0)+(f.body.includes(t)?8:0);
      n++;
    }
    return s+(n===tokens.length?500:0);
  }
  function searchItems(items, query, scenarioId, weight) {
    if (!Array.isArray(items)) return [];
    var filtered = items.filter(function (item) {
      return !normalize(scenarioId) || normalize(scenarioId) === "all"
        ? true
        : matchesScenario(item, scenarioId);
    });
    var terms = queryTerms(query);
    if (!terms.length) return filtered;
    var tokens=tokenize(query);
    if(tokens.length===1 && terms.length===1)terms=variants(tokens[0]);

    return filtered.map(function (item, index) {
      var score=tokens.length>1 ? rank(item||{},tokens) : bestFieldScore(item || {},terms);
      if (score>0 && weight) score+=Math.min(5,weight(item));
      return { item:item, score:score, index:index };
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
    compose:compose, missing:missing,
    matchesScenario: matchesScenario,
    searchItems: searchItems
  };

  root.__jsbPromptLibraryGoalSearch = api;
  if (typeof module !== "undefined" && module && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
