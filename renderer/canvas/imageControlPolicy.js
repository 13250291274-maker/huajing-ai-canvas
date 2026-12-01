(function installImageControlPolicy(global) {
  "use strict";

  const STORAGE_KEYS = {
    customPresets: "jsbImageControlCustomPresets",
    customStyles: "jsbImageControlCustomStyles",
    favorites: "jsbImageControlFavorites",
    recents: "jsbImageControlRecent",
    cameraSets: "jsbImageControlCameraSets",
  };

  const FILTER_CATALOG = [
    { id: "filter-film", name: "复古胶片", category: "胶片", prompt: "呈现细腻的胶片颗粒与柔和色彩过渡，保留真实材质和自然光影。", previewKey: "filter-film" },
    { id: "filter-warm", name: "暖调日光", category: "暖色", prompt: "采用温暖自然的日光色调，明暗过渡柔和，肤色与材质保持自然。", previewKey: "filter-warm" },
    { id: "filter-cool", name: "清透冷调", category: "冷色", prompt: "使用清透克制的冷色调与干净层次，保留主体颜色和细节。", previewKey: "filter-cool" },
    { id: "filter-cinematic", name: "电影质感", category: "电影", prompt: "营造电影感的层次光影与沉稳色彩，避免过度饱和，保持画面细节。", previewKey: "filter-cinematic" },
    { id: "filter-natural", name: "通透原片", category: "自然", prompt: "保持自然清透的基础摄影质感，准确保留原始色彩、曝光和材质细节，不添加明显风格化处理。", previewKey: "filter-natural" },
    { id: "filter-fuji", name: "富士青绿胶片", category: "胶片", prompt: "采用细腻的青绿色胶片层次、柔和高光和自然肤色，保留准确主体颜色与照片细节。", previewKey: "filter-fuji" },
    { id: "filter-ilford", name: "伊尔福黑白", category: "黑白", prompt: "呈现经典黑白胶片影调，以丰富灰阶、清晰中间调和克制颗粒表现质感，不丢失暗部细节。", previewKey: "filter-ilford" },
    { id: "filter-polaroid", name: "拍立得雾感", category: "胶片", prompt: "模拟即时成像的柔和低反差色调与轻微褪色感，保留真实构图、主体颜色和细节。", previewKey: "filter-polaroid" },
    { id: "filter-cinema-glow", name: "电影光效", category: "电影", prompt: "在高光周围加入克制的柔和光晕，塑造电影感明暗层次，同时保持主体边缘清楚、肤色自然。", previewKey: "filter-cinema-glow" },
    { id: "filter-hdr", name: "HDR高动态", category: "光效", prompt: "提升高光与阴影区域的可见细节，增强局部层次但避免过度锐化、边缘光晕和不自然饱和。", previewKey: "filter-hdr" },
    { id: "filter-soft-focus", name: "柔焦效果", category: "柔光", prompt: "以轻柔漫射光和细腻柔焦营造梦幻氛围，保持主体五官、轮廓与重要细节清晰可辨。", previewKey: "filter-soft-focus" },
    { id: "filter-grain", name: "胶片颗粒", category: "胶片", prompt: "加入均匀细腻且自然的胶片颗粒与轻微色彩起伏，保留照片纹理和主体清晰度。", previewKey: "filter-grain" },
    { id: "filter-cyberpunk", name: "赛博霓虹", category: "创意", prompt: "使用青蓝与洋红霓虹形成鲜明但克制的夜景色彩关系，保留主体肤色、环境结构与光源方向。", previewKey: "filter-cyberpunk" },
    { id: "filter-vintage", name: "复古褪色色调", category: "复古", prompt: "采用温和褪色、低饱和暖色和柔和黑位的复古影调，保留真实细节与自然光线。", previewKey: "filter-vintage" },
    { id: "filter-portrait-skin", name: "自然人像肤色", category: "人像质感", prompt: "呈现柔和自然的人像色调，保持人物身份、五官比例和真实肤色，保留细腻皮肤纹理，避免过度磨皮。", previewKey: "filter-portrait-skin", previewRole: "character" },
    { id: "filter-skin-clear", name: "清透美颜", category: "人像质感", prompt: "轻柔均匀人像肤色并提亮面部，保留原有五官、身份特征、自然毛孔和发丝细节。", previewKey: "filter-skin-clear", previewRole: "character" },
    { id: "filter-skin-soft", name: "柔肤美颜", category: "人像质感", prompt: "柔和肤色不均与细小瑕疵，同时保留真实皮肤纹理、面部轮廓、五官比例和人物身份。", previewKey: "filter-skin-soft", previewRole: "character" },
    { id: "filter-skin-texture", name: "细腻肌理", category: "人像质感", prompt: "以自然光影凸显细腻皮肤肌理和真实质感，保持肤色、面部结构与身份特征不变。", previewKey: "filter-skin-texture", previewRole: "character" },
    { id: "filter-skin-cream", name: "奶油肌", category: "人像质感", prompt: "呈现柔和细腻、明亮通透的奶油肌肤质感，保留自然肤理和五官细节，避免塑料感。", previewKey: "filter-skin-cream", previewRole: "character" },
    { id: "filter-skin-matte", name: "哑光肌理", category: "人像质感", prompt: "降低皮肤油亮反光，塑造柔和哑光肤质与自然阴影，保留毛孔、发丝和面部细节。", previewKey: "filter-skin-matte", previewRole: "character" },
  ];

  const FUNCTION_CATALOG = [
    { id: "function-hd-retouch", name: "通用高清精修", category: "精修", prompt: "在保留原有主体、构图和色彩的基础上，提升画面清晰度、材质细节与光影层次，避免过度锐化和不必要的内容改动。", previewKey: "function-hd-retouch" },
    { id: "function-product-photo", name: "商业商品摄影", category: "商品", prompt: "呈现专业商业商品摄影效果，准确保留商品外形、颜色、标签和品牌标识，使用干净布光并细致表现材质。", previewKey: "function-product-photo" },
    { id: "function-ecommerce-poster", name: "电商海报", category: "海报", prompt: "优化电商海报的画面质感与信息可读性，保留原有商品、文案、Logo、版式和信息层级，不新增或删改内容。", previewKey: "function-ecommerce-poster" },
    { id: "function-text-repair", name: "文字清晰修复", category: "文字", prompt: "改善画面中已有文字的清晰度并保留原文和换行；仅在字形可可靠辨认时修复，无法确认时不要猜测、补写或改写。", previewKey: "function-text-repair" },
    { id: "function-natural-skin", name: "自然肤质细节", category: "人像质感", prompt: "在人像修饰中保留人物身份、五官比例和自然肤理，轻柔均匀肤色与光线，保留毛孔和细节，避免磨皮塑料感。", previewKey: "function-natural-skin", previewRole: "character" },
    { id: "function-portrait-light", name: "人像柔光层次", category: "人像质感", prompt: "改善人像的面部光线与明暗过渡，呈现柔和通透的摄影质感；保持五官、发型和服饰不变，不改变人物身份。", previewKey: "function-portrait-light", previewRole: "character" },
    { id: "function-panorama", name: "全景场景图", category: "场景", prompt: "将场景拓展为连续完整的全景视图，保持地平线、透视、光照和物体比例一致，不重复或遗漏主要元素。", previewKey: "function-panorama" },
    { id: "function-character-sheet", name: "角色三视图", category: "角色", prompt: "生成角色正面、侧面和背面三视图，严格保持脸部特征、发型、服装结构、配色和身材比例一致，使用干净统一背景。", previewKey: "function-character-sheet" },
    { id: "function-storyboard", name: "分镜构图", category: "分镜", prompt: "将画面整理为连贯的电影分镜构图，保持人物、场景和关键道具一致，通过机位与景别变化表现动作顺序。", previewKey: "function-storyboard" },
    { id: "function-prop-sheet", name: "道具设计图", category: "设计图", prompt: "以清楚易读的多角度展示方式呈现主要道具，保持外形、比例、材质和装饰细节一致，采用简洁背景。", previewKey: "function-prop-sheet" },
  ];

  const STYLE_CATALOG = [
    { id: "style-natural-portrait", name: "自然人像", category: "真人", prompt: "自然人像摄影风格，柔和真实的光线，保留皮肤纹理与人物特征。", previewKey: "style-natural-portrait", previewRole: "character" },
    { id: "style-editorial", name: "时尚杂志", category: "真人", prompt: "高质感时尚杂志摄影风格，讲究造型、构图与光线层次，保持真实材质。", previewKey: "style-editorial", previewRole: "character" },
    { id: "style-portrait-soft-light", name: "柔光肖像", category: "真人", prompt: "柔和肖像摄影风格，以自然漫射光塑造面部层次，保留真实肤质、五官与人物身份。", previewKey: "style-portrait-soft-light", previewRole: "character" },
    { id: "style-portrait-film", name: "胶片人像", category: "真人", prompt: "经典彩色胶片人像质感，呈现温和颗粒、自然肤色和克制的色彩过渡，保留人物细节。", previewKey: "style-portrait-film", previewRole: "character" },
    { id: "style-portrait-monochrome", name: "黑白肖像", category: "真人", prompt: "细腻黑白肖像摄影，使用丰富灰阶和柔和反差表现面部结构，保持真实肤理与身份特征。", previewKey: "style-portrait-monochrome", previewRole: "character" },
    { id: "style-portrait-documentary", name: "纪实人像", category: "真人", prompt: "自然纪实人像摄影，保留现场光线、真实表情和生活化细节，避免过度修饰。", previewKey: "style-portrait-documentary", previewRole: "character" },
    { id: "style-portrait-beauty", name: "清透写真", category: "真人", prompt: "清透写真摄影质感，光线干净柔和、肤色自然通透，保留五官比例、发丝和皮肤细节。", previewKey: "style-portrait-beauty", previewRole: "character" },
    { id: "style-portrait-classic", name: "经典棚拍", category: "真人", prompt: "经典人像棚拍风格，以有方向感的柔和布光塑造轮廓，呈现沉稳背景与细腻肤色。", previewKey: "style-portrait-classic", previewRole: "character" },
    { id: "style-watercolor", name: "清新水彩", category: "2D", prompt: "清新水彩插画风格，保留自然笔触、透明叠色与轻盈留白。", previewKey: "style-watercolor" },
    { id: "style-flat-illustration", name: "现代扁平插画", category: "2D", prompt: "现代扁平插画风格，使用清晰形状、简洁色块和利落轮廓。", previewKey: "style-flat-illustration" },
    { id: "style-ink-line", name: "细线墨绘", category: "2D", prompt: "细线墨绘插画风格，以流畅线条、克制排线和留白组织画面，保留主体轮廓与细节。", previewKey: "style-ink-line" },
    { id: "style-gouache", name: "不透明水粉", category: "2D", prompt: "不透明水粉插画风格，采用柔和色块、可见笔触和温暖纸面质感，保持画面层次清晰。", previewKey: "style-gouache" },
    { id: "style-pastel", name: "柔彩粉画", category: "2D", prompt: "柔彩粉画风格，使用朦胧边缘、轻柔色粉和细腻纸感，营造安静明亮的氛围。", previewKey: "style-pastel" },
    { id: "style-anime-cel", name: "日系赛璐璐", category: "2D", prompt: "日系赛璐璐动画风格，使用清楚轮廓线、简洁分层阴影和明快配色，保持主体特征。", previewKey: "style-anime-cel" },
    { id: "style-paper-cut", name: "纸艺剪贴", category: "2D", prompt: "纸艺剪贴插画风格，以简洁色面、清晰层叠边缘和轻微纸张纹理构成画面。", previewKey: "style-paper-cut" },
    { id: "style-stylized-3d", name: "柔和 3D", category: "3D", prompt: "柔和精致的 3D 渲染风格，采用圆润造型、细腻材质和柔和全局光照。", previewKey: "style-stylized-3d" },
    { id: "style-product-render", name: "产品渲染", category: "3D", prompt: "高品质产品 3D 渲染风格，清楚表现产品结构、表面材质、反射和接触阴影。", previewKey: "style-product-render" },
    { id: "style-clay-render", name: "哑光陶土 3D", category: "3D", prompt: "哑光陶土质感的 3D 渲染，采用圆润造型、细腻微纹理和柔和接触阴影。", previewKey: "style-clay-render" },
    { id: "style-glass-render", name: "通透玻璃 3D", category: "3D", prompt: "通透玻璃材质的 3D 渲染，准确表现折射、高光与边缘厚度，保持结构清楚。", previewKey: "style-glass-render" },
    { id: "style-ceramic-render", name: "釉面陶瓷 3D", category: "3D", prompt: "釉面陶瓷 3D 渲染风格，表现细腻光泽、柔和反射和真实器物比例。", previewKey: "style-ceramic-render" },
    { id: "style-low-poly", name: "几何低多边形", category: "3D", prompt: "几何低多边形 3D 风格，以简洁折面、清晰体块和协调色彩重塑造型。", previewKey: "style-low-poly" },
    { id: "style-soft-product", name: "柔光产品静物", category: "3D", prompt: "柔光产品静物渲染，使用克制反射、细腻材质和干净背景表现产品形态。", previewKey: "style-soft-product" },
    { id: "style-windowlight-portrait", name: "窗边自然光", category: "真人", prompt: "窗边人像摄影，以侧向散射日光勾勒面部轮廓，背景保持简洁；保留人物身份、五官比例、发型、肤色与皮肤纹理。", previewKey: "style-windowlight-portrait", previewRole: "character" },
    { id: "style-night-flash-street", name: "夜间直闪街拍", category: "真人", prompt: "夜间街头直闪人像摄影，让人物清晰曝光，同时保留霓虹招牌与环境暗部，加入轻微胶片颗粒；保持人物身份、服饰和自然肤色。", previewKey: "style-night-flash-street", previewRole: "character" },
    { id: "style-outdoor-backlit", name: "户外逆光肖像", category: "真人", prompt: "户外逆光肖像摄影，以日落边缘光勾勒发丝和肩部，面部使用柔和补光，背景自然虚化；保留五官、肤质和人物身份。", previewKey: "style-outdoor-backlit", previewRole: "character" },
    { id: "style-sports-action-portrait", name: "运动瞬间抓拍", category: "真人", prompt: "运动人像抓拍风格，使用高速快门凝固动作与飞扬衣料，背景保留适度动感线索；保持人物身份、体态比例和运动装备细节。", previewKey: "style-sports-action-portrait", previewRole: "character" },
    { id: "style-travel-environment-portrait", name: "旅行环境肖像", category: "真人", prompt: "旅行环境人像摄影，将人物置于具有空间纵深的真实街巷或自然景观中，以环境光呈现地点氛围；保留人物身份、服饰和场景结构。", previewKey: "style-travel-environment-portrait", previewRole: "character" },
    { id: "style-underwater-portrait", name: "水下人像", category: "真人", prompt: "水下人像摄影，呈现清澈水体中的柔和光束、自然漂浮的发丝与细微水纹，肤色保持可信；保留人物身份、五官和服装设计。", previewKey: "style-underwater-portrait", previewRole: "character" },
    { id: "style-woodcut-print", name: "木刻版画", category: "2D", prompt: "木刻版画插画，以有节奏的粗细刻线、块面阴影和两到三种套色组织画面，保留纸张纤维与手工套印的轻微错位。", previewKey: "style-woodcut-print" },
    { id: "style-retro-comic-halftone", name: "复古漫画网点", category: "2D", prompt: "复古漫画插画，使用醒目黑色轮廓、规则半调网点阴影和有限高对比色板，保留清楚的主体表情与动作线。", previewKey: "style-retro-comic-halftone" },
    { id: "style-colored-pencil-storybook", name: "彩铅绘本", category: "2D", prompt: "彩铅绘本插画，以可见的短线排笔叠出颜色和体积，保留纸面颗粒、柔和轮廓及温暖的手绘感。", previewKey: "style-colored-pencil-storybook" },
    { id: "style-editorial-collage", name: "杂志纸片拼贴", category: "2D", prompt: "杂志纸片拼贴插画，将照片质感色块、印刷文字纹理与撕边纸片分层组合，使用明确的前后遮挡和有限配色，保持主体轮廓可辨。", previewKey: "style-editorial-collage" },
    { id: "style-pixel-art", name: "复古像素艺术", category: "2D", prompt: "16位机时代像素插画，使用清晰像素网格、有限色板和阶梯状轮廓塑造主体，避免平滑渐变与抗锯齿，保持小尺寸下的辨识度。", previewKey: "style-pixel-art" },
    { id: "style-isometric-infographic", name: "等距科普插画", category: "2D", prompt: "等距科普插画，以统一的三分之二视角绘制结构清楚的物体和场景，使用简洁色块、细描边与柔和投影，保留部件间的空间关系。", previewKey: "style-isometric-infographic" },
    { id: "style-miniature-diorama", name: "微缩模型场景", category: "3D", prompt: "微缩模型 3D 场景，呈现可辨认的手工模型尺度、精细微小道具和浅景深，使用柔和棚灯与自然接触阴影，保持空间结构清晰。", previewKey: "style-miniature-diorama" },
    { id: "style-hard-surface-mechanical", name: "机械硬表面渲染", category: "3D", prompt: "机械硬表面 3D 渲染，以精确倒角、装配缝隙、螺栓和分区材质表现结构，使用方向明确的冷暖轮廓光，保持零件连接关系合理。", previewKey: "style-hard-surface-mechanical" },
    { id: "style-plush-toy", name: "毛绒玩具质感", category: "3D", prompt: "毛绒玩具 3D 渲染，表现短绒纤维、柔软填充体积和细致缝线，采用温暖漫射光与柔和阴影，保持玩具五官和整体造型清晰。", previewKey: "style-plush-toy" },
    { id: "style-voxel-block", name: "体素积木世界", category: "3D", prompt: "体素积木 3D 风格，以边界整齐的立方体单元搭建主体和环境，使用分层体块、统一网格与清楚投影，保留可辨认的整体轮廓。", previewKey: "style-voxel-block" },
    { id: "style-poured-resin", name: "浇注树脂艺术", category: "3D", prompt: "浇注树脂 3D 材质表现，呈现半透明厚度、内部流动色带、细小气泡与湿润高光，边缘折射清楚且不过度遮挡主体结构。", previewKey: "style-poured-resin" },
    { id: "style-volumetric-fantasy", name: "体积光幻想场景", category: "3D", prompt: "奇幻场景 3D 渲染，以可见体积光穿过薄雾，配合分层远景、明确主光源和细腻环境反射，保持主体边缘与空间纵深清楚。", previewKey: "style-volumetric-fantasy" },
    { id: "style-series-natural", name: "自然剧集感", category: "真人", prompt: "自然剧集摄影风格，采用克制的生活化光线、真实色彩与轻微景深，保留人物或主体身份、服饰材质、细节以及原始构图和布局。", previewKey: "style-series-natural", previewRole: "character" },
    { id: "style-neon-street", name: "霓虹街头电影", category: "真人", prompt: "霓虹街头电影摄影，使用青蓝与洋红的夜景光源、湿润反射和适度颗粒；保留人物身份、主体比例、细节、原始构图与布局。", previewKey: "style-neon-street", previewRole: "character" },
    { id: "style-hong-kong-retro", name: "港风复古电影", category: "真人", prompt: "香港复古电影风格，以暖黄街灯与青绿色阴影形成胶片层次，保留真实肤色、人物身份、主体细节和原始构图布局。", previewKey: "style-hong-kong-retro", previewRole: "character" },
    { id: "style-french-new-wave", name: "法国新浪潮", category: "真人", prompt: "法国新浪潮电影风格，采用自然光、高反差黑白或低饱和色彩与随性纪实镜头感；保留人物与主体细节、原始构图和布局。", previewKey: "style-french-new-wave", previewRole: "character" },
    { id: "style-western-cinema", name: "西部电影", category: "真人", prompt: "西部电影风格，使用开阔天空、尘土质感、金色侧光与沉稳大地色；保留主体身份、比例、细节及原始构图布局。", previewKey: "style-western-cinema", previewRole: "character" },
    { id: "style-wuxia-cinema", name: "武侠电影", category: "真人", prompt: "东方武侠电影风格，采用山水雾气、流动衣袂、克制冷暖光和电影级纵深；保留人物身份、服饰、道具、主体比例和原始构图布局。", previewKey: "style-wuxia-cinema", previewRole: "character" },
    { id: "style-cyberpunk-portrait", name: "赛博朋克肖像", category: "真人", prompt: "赛博朋克肖像摄影，使用霓虹边缘光、城市夜色与青紫色对比，保留真实肤色、人物身份、主体细节、原始构图和布局。", previewKey: "style-cyberpunk-portrait", previewRole: "character" },
    { id: "style-70s-film", name: "70年代胶片", category: "真人", prompt: "70年代胶片电影风格，呈现暖色偏移、柔和颗粒、低对比高光和复古曝光，保留人物或主体身份、真实细节和原始构图布局。", previewKey: "style-70s-film", previewRole: "character" },
    { id: "style-studio-editorial", name: "棚拍编辑风", category: "真人", prompt: "摄影棚编辑风格，使用精确主光、干净背景与高级时尚色彩表现质感，保留人物身份、服饰材质、主体细节及原始构图布局。", previewKey: "style-studio-editorial", previewRole: "character" },
    { id: "style-sports-highspeed", name: "高速运动摄影", category: "真人", prompt: "高速运动摄影风格，以快门凝固动作、清晰运动细节和有方向感的光线表现速度；保留人物或主体比例、装备、细节和原始构图布局。", previewKey: "style-sports-highspeed", previewRole: "character" },
    { id: "style-travel-documentary", name: "旅行纪实电影", category: "真人", prompt: "旅行纪实电影风格，使用现场环境光、真实色彩与空间纵深呈现地点氛围；保留人物身份、环境结构、主体细节和原始构图布局。", previewKey: "style-travel-documentary", previewRole: "character" },
    { id: "style-rainy-drama", name: "雨夜剧情片", category: "真人", prompt: "雨夜剧情片风格，呈现玻璃水滴、湿地反光、柔和阴影与克制冷色调；保留人物身份、主体细节、原始构图和布局。", previewKey: "style-rainy-drama", previewRole: "character" },
    { id: "style-summer-romance", name: "夏日浪漫电影", category: "真人", prompt: "夏日浪漫电影风格，使用明亮日光、轻柔暖色、自然风和浅景深营造清新氛围；保留人物身份、主体细节与原始构图布局。", previewKey: "style-summer-romance", previewRole: "character" },
    { id: "style-beauty-campaign", name: "美妆广告大片", category: "真人", prompt: "美妆广告摄影风格，使用均匀柔光、精致高光与干净色彩表现肌肤和妆容；保留人物身份、五官比例、主体细节与原始构图布局。", previewKey: "style-beauty-campaign", previewRole: "character" },
    { id: "style-noir-portrait", name: "黑色电影肖像", category: "真人", prompt: "黑色电影肖像风格，使用硬朗侧光、深沉阴影、烟雾层次与低饱和色彩；保留人物身份、五官比例、肤理、主体细节和原始构图布局。", previewKey: "style-noir-portrait", previewRole: "character" },
    { id: "style-instant-film", name: "即时成像胶片", category: "真人", prompt: "即时成像胶片风格，采用柔和低反差、轻微褪色、白边相纸质感与自然闪光；保留人物或主体身份、细节以及原始构图和布局。", previewKey: "style-instant-film", previewRole: "character" },
    { id: "style-japanese-manga", name: "日式漫画", category: "2D", prompt: "日式漫画插画风格，使用清晰墨线、分镜式明暗、网点或简洁阴影和富有表情的造型；保留主体身份、比例、细节、原始构图与布局。", previewKey: "style-japanese-manga" },
    { id: "style-gongbi", name: "工笔重彩", category: "2D", prompt: "工笔重彩绘画风格，以细密线描、平整设色、精致纹样和雅致留白表现画面；保留主体比例、细节、原始构图和布局。", previewKey: "style-gongbi" },
    { id: "style-classical-oil", name: "古典油画", category: "2D", prompt: "古典油画风格，采用层层罩染、丰富明暗、细腻笔触与稳重色彩；保留主体身份、形体比例、细节和原始构图布局。", previewKey: "style-classical-oil" },
    { id: "style-medieval-illumination", name: "中世纪手抄本", category: "2D", prompt: "中世纪手抄本插画风格，使用金色装饰、平面构图、细密边框和矿物色彩；保留主体轮廓、比例、细节以及原始构图布局。", previewKey: "style-medieval-illumination" },
    { id: "style-vaporwave", name: "蒸汽波艺术", category: "2D", prompt: "蒸汽波视觉风格，使用粉紫青蓝渐变、复古电脑图形、故障纹理和梦幻光泽；保留主体轮廓、比例、细节及原始构图布局。", previewKey: "style-vaporwave" },
    { id: "style-pop-art", name: "波普艺术", category: "2D", prompt: "波普艺术风格，采用高饱和色块、粗黑轮廓、重复构图与漫画网点；保留主体识别特征、比例、细节和原始构图布局。", previewKey: "style-pop-art" },
    { id: "style-crayon-doodle", name: "蜡笔涂鸦", category: "2D", prompt: "蜡笔涂鸦风格，以稚拙手绘线条、可见蜡笔颗粒和明快色块表现画面；保留主体轮廓、比例、细节以及原始构图布局。", previewKey: "style-crayon-doodle" },
    { id: "style-chalk-pastel", name: "粉笔粉彩", category: "2D", prompt: "粉笔粉彩画风格，呈现柔和粉末纹理、朦胧叠色和黑板或纸面质感；保留主体轮廓、比例、细节、原始构图和布局。", previewKey: "style-chalk-pastel" },
    { id: "style-cyanotype-botanical", name: "蓝晒植物", category: "2D", prompt: "蓝晒植物艺术风格，使用深浅靛蓝与留白形成植物标本般的平面层次；保留主体轮廓、细节、比例及原始构图布局。", previewKey: "style-cyanotype-botanical" },
    { id: "style-ukiyo-e", name: "浮世绘", category: "2D", prompt: "日本浮世绘木版画风格，使用平涂色块、流畅轮廓、装饰性纹样和有限色板；保留主体轮廓、比例、细节和原始构图布局。", previewKey: "style-ukiyo-e" },
    { id: "style-architectural-sketch", name: "建筑手绘草图", category: "2D", prompt: "建筑手绘草图风格，以透视准确的线稿、轻柔马克笔或淡彩填色表现空间；保留建筑结构、主体比例、细节、原始构图与布局。", previewKey: "style-architectural-sketch" },
    { id: "style-vintage-picturebook", name: "复古绘本", category: "2D", prompt: "复古儿童绘本风格，采用温暖纸张色调、可见印刷纹理、柔和轮廓与叙事性笔触；保留主体身份、比例、细节以及原始构图布局。", previewKey: "style-vintage-picturebook" },
    { id: "style-paper-sculpture", name: "纸张立体雕塑", category: "2D", prompt: "纸张立体雕塑风格，以折叠、切割和层叠纸面形成清晰体积，表现纸纤维与柔和阴影；保留主体比例、细节、原始构图和布局。", previewKey: "style-paper-sculpture" },
    { id: "style-comic-storyboard", name: "漫画分镜", category: "2D", prompt: "漫画分镜风格，使用明确格线、黑白或有限色调、动作线和叙事性画面节奏；保留主体身份、动作、细节、原始构图与布局。", previewKey: "style-comic-storyboard" },
    { id: "style-sci-fi-concept", name: "科幻概念设计", category: "2D", prompt: "科幻概念设计风格，以结构清楚的机械细节、未来材质、冷色光影和环境氛围塑造画面；保留主体结构、比例、细节、原始构图布局。", previewKey: "style-sci-fi-concept" },
    { id: "style-minimal-geometry", name: "极简几何", category: "2D", prompt: "极简几何插画风格，使用纯净色块、基础几何形体、克制留白和清晰边界；保留主体识别特征、比例、细节及原始构图布局。", previewKey: "style-minimal-geometry" },
  ];

  const CAMERA_CATALOG = {
    cameras: [
      { id: "camera-standard", name: "全画幅数码相机", brand: "通用", model: "全画幅数码相机", previewKey: "camera-neutral" },
      { id: "camera-medium", name: "中画幅相机", brand: "Fujifilm", model: "中画幅相机", previewKey: "camera-medium" },
      { id: "camera-film", name: "35mm 胶片相机", brand: "Kodak", model: "35mm 胶片相机", previewKey: "camera-film" },
      { id: "camera-sony-a7r5", name: "Sony α7R V", brand: "Sony", model: "α7R V", previewKey: "camera-clean-digital" },
      { id: "camera-canon-r5ii", name: "Canon EOS R5 Mark II", brand: "Canon", model: "EOS R5 Mark II", previewKey: "camera-clean-digital" },
      { id: "camera-nikon-z8", name: "Nikon Z8", brand: "Nikon", model: "Z8", previewKey: "camera-clean-digital" },
      { id: "camera-fujifilm-gfx100ii", name: "Fujifilm GFX100 II", brand: "Fujifilm", model: "GFX100 II", previewKey: "camera-medium" },
      { id: "camera-leica-q3", name: "Leica Q3", brand: "Leica", model: "Q3", previewKey: "camera-filmic" },
      { id: "camera-hasselblad-x2d", name: "Hasselblad X2D 100C", brand: "Hasselblad", model: "X2D 100C", previewKey: "camera-medium" },
      { id: "camera-phaseone-xf", name: "Phase One XF IQ4", brand: "Phase One", model: "XF IQ4", previewKey: "camera-medium" },
      { id: "camera-panasonic-s5iix", name: "Panasonic Lumix S5IIX", brand: "Panasonic", model: "Lumix S5IIX", previewKey: "camera-clean-digital" },
      { id: "camera-om-1ii", name: "OM SYSTEM OM-1 Mark II", brand: "OM SYSTEM", model: "OM-1 Mark II", previewKey: "camera-clean-digital" },
      { id: "camera-pentax-k3iii", name: "Pentax K-3 Mark III", brand: "Pentax", model: "K-3 Mark III", previewKey: "camera-documentary" },
      { id: "camera-ricoh-griii-x", name: "Ricoh GR IIIx", brand: "Ricoh", model: "GR IIIx", previewKey: "camera-documentary" },
      { id: "camera-sigma-fpl", name: "Sigma fp L", brand: "Sigma", model: "fp L", previewKey: "camera-clean-digital" },
      { id: "camera-sony-a1", name: "Sony α1", brand: "Sony", model: "α1", previewKey: "camera-clean-digital" },
      { id: "camera-canon-r6ii", name: "Canon EOS R6 Mark II", brand: "Canon", model: "EOS R6 Mark II", previewKey: "camera-clean-digital" },
      { id: "camera-nikon-zf", name: "Nikon Zf", brand: "Nikon", model: "Zf", previewKey: "camera-filmic" },
      { id: "camera-fujifilm-xt5", name: "Fujifilm X-T5", brand: "Fujifilm", model: "X-T5", previewKey: "camera-filmic" },
      { id: "camera-leica-sl3", name: "Leica SL3", brand: "Leica", model: "SL3", previewKey: "camera-clean-digital" },
      { id: "camera-hasselblad-907x", name: "Hasselblad 907X CFV 100C", brand: "Hasselblad", model: "907X CFV 100C", previewKey: "camera-medium" },
      { id: "camera-pentax-67", name: "Pentax 67", brand: "Pentax", model: "67", previewKey: "camera-film" },
      { id: "camera-leica-m6", name: "Leica M6", brand: "Leica", model: "M6", previewKey: "camera-film" },
      { id: "camera-contax-t2", name: "Contax T2", brand: "Contax", model: "T2", previewKey: "camera-film" },
      { id: "camera-rolleiflex-28f", name: "Rolleiflex 2.8F", brand: "Rolleiflex", model: "2.8F", previewKey: "camera-film" },
      { id: "camera-mamiya-rz67", name: "Mamiya RZ67", brand: "Mamiya", model: "RZ67", previewKey: "camera-film" },
      { id: "camera-arri-alexa35", name: "ARRI ALEXA 35", brand: "ARRI", model: "ALEXA 35", previewKey: "camera-cinema" },
      { id: "camera-arri-alexa65", name: "ARRI ALEXA 65", brand: "ARRI", model: "ALEXA 65", previewKey: "camera-cinema" },
      { id: "camera-red-vraptor", name: "RED V-RAPTOR XL 8K", brand: "RED", model: "V-RAPTOR XL 8K", previewKey: "camera-cinema" },
      { id: "camera-red-komodo-x", name: "RED KOMODO-X", brand: "RED", model: "KOMODO-X", previewKey: "camera-cinema" },
      { id: "camera-sony-venice2", name: "Sony VENICE 2", brand: "Sony", model: "VENICE 2", previewKey: "camera-cinema" },
      { id: "camera-canon-c500ii", name: "Canon EOS C500 Mark II", brand: "Canon", model: "EOS C500 Mark II", previewKey: "camera-cinema" },
      { id: "camera-ursa-mini12k", name: "Blackmagic URSA Mini Pro 12K", brand: "Blackmagic", model: "URSA Mini Pro 12K", previewKey: "camera-cinema" },
      { id: "camera-pocket6kpro", name: "Blackmagic Pocket Cinema 6K Pro", brand: "Blackmagic", model: "Pocket Cinema 6K Pro", previewKey: "camera-cinema" },
      { id: "camera-varicam-lt", name: "Panasonic VARICAM LT", brand: "Panasonic", model: "VARICAM LT", previewKey: "camera-cinema" },
      { id: "camera-fujifilm-xh2s", name: "Fujifilm X-H2S", brand: "Fujifilm", model: "X-H2S", previewKey: "camera-documentary" },
      { id: "camera-nikon-z9", name: "Nikon Z9", brand: "Nikon", model: "Z9", previewKey: "camera-clean-digital" },
      { id: "camera-canon-r5", name: "Canon EOS R5", brand: "Canon", model: "EOS R5", previewKey: "camera-clean-digital" },
      { id: "camera-sony-fx3", name: "Sony FX3", brand: "Sony", model: "FX3", previewKey: "camera-cinema" },
      { id: "camera-kodak-ektar-h35", name: "Kodak EKTAR H35", brand: "Kodak", model: "EKTAR H35", previewKey: "camera-film" },
    ],
    lenses: [
      { id: "lens-prime", name: "标准定焦镜头", brand: "通用", model: "标准定焦", previewKey: "lens-standard" },
      { id: "lens-portrait", name: "人像镜头", brand: "Canon", model: "人像镜头", previewKey: "lens-portrait" },
      { id: "lens-macro", name: "微距镜头", brand: "Nikon", model: "微距镜头", previewKey: "lens-macro" },
      { id: "lens-ultrawide-14", name: "14mm 超广角定焦", brand: "Sigma", model: "14mm", previewKey: "lens-ultrawide" },
      { id: "lens-ultrawide-20", name: "20mm 超广角定焦", brand: "Nikon", model: "20mm", previewKey: "lens-ultrawide" },
      { id: "lens-wide-24", name: "24mm 广角定焦", brand: "Sony", model: "24mm", previewKey: "lens-wide" },
      { id: "lens-wide-28", name: "28mm 广角定焦", brand: "Canon", model: "28mm", previewKey: "lens-wide" },
      { id: "lens-wide-35", name: "35mm 广角定焦", brand: "Zeiss", model: "35mm", previewKey: "lens-wide" },
      { id: "lens-standard-50", name: "50mm 标准定焦", brand: "Sony", model: "50mm", previewKey: "lens-standard" },
      { id: "lens-standard-58", name: "58mm 标准定焦", brand: "Nikon", model: "58mm", previewKey: "lens-standard" },
      { id: "lens-portrait-85", name: "85mm 人像定焦", brand: "Sony", model: "85mm", previewKey: "lens-portrait" },
      { id: "lens-portrait-105", name: "105mm 人像定焦", brand: "Sigma", model: "105mm", previewKey: "lens-portrait" },
      { id: "lens-portrait-135", name: "135mm 人像定焦", brand: "Canon", model: "135mm", previewKey: "lens-portrait" },
      { id: "lens-tele-200", name: "200mm 远摄定焦", brand: "Nikon", model: "200mm", previewKey: "lens-tele" },
      { id: "lens-tele-300", name: "300mm 超远摄定焦", brand: "Canon", model: "300mm", previewKey: "lens-tele" },
      { id: "lens-zoom-16-35", name: "16–35mm 广角变焦", brand: "Sony", model: "16–35mm", previewKey: "lens-wide" },
      { id: "lens-zoom-24-70", name: "24–70mm 标准变焦", brand: "Nikon", model: "24–70mm", previewKey: "lens-standard" },
      { id: "lens-zoom-24-105", name: "24–105mm 标准变焦", brand: "Canon", model: "24–105mm", previewKey: "lens-standard" },
      { id: "lens-zoom-70-200", name: "70–200mm 远摄变焦", brand: "Sony", model: "70–200mm", previewKey: "lens-tele" },
      { id: "lens-zoom-100-400", name: "100–400mm 远摄变焦", brand: "Fujifilm", model: "100–400mm", previewKey: "lens-tele" },
      { id: "lens-zoom-200-600", name: "200–600mm 超远摄变焦", brand: "Sony", model: "200–600mm", previewKey: "lens-tele" },
      { id: "lens-cinema-24", name: "24mm 电影定焦", brand: "Cooke", model: "S4/i 24mm", previewKey: "lens-cinema" },
      { id: "lens-cinema-35", name: "35mm 电影定焦", brand: "ARRI", model: "Master Prime 35mm", previewKey: "lens-cinema" },
      { id: "lens-cinema-50", name: "50mm 电影定焦", brand: "Cooke", model: "S4/i 50mm", previewKey: "lens-cinema" },
      { id: "lens-cinema-75", name: "75mm 电影定焦", brand: "Zeiss", model: "Supreme Prime 75mm", previewKey: "lens-cinema" },
      { id: "lens-anamorphic-40", name: "40mm 变形宽银幕镜头", brand: "Atlas", model: "Orion 40mm", previewKey: "lens-anamorphic" },
      { id: "lens-anamorphic-50", name: "50mm 变形宽银幕镜头", brand: "Viltrox", model: "EPIC 50mm", previewKey: "lens-anamorphic" },
      { id: "lens-anamorphic-75", name: "75mm 变形宽银幕镜头", brand: "Atlas", model: "Orion 75mm", previewKey: "lens-anamorphic" },
      { id: "lens-vintage-helio-58", name: "Helios 44-2 58mm", brand: "Helios", model: "44-2 58mm", previewKey: "lens-vintage" },
      { id: "lens-vintage-petzval-85", name: "Petzval 85mm", brand: "Lomography", model: "Petzval 85mm", previewKey: "lens-vintage" },
      { id: "lens-soft-focus-100", name: "100mm 柔焦镜头", brand: "Nikon", model: "DC 105mm", previewKey: "lens-soft" },
      { id: "lens-shift-90", name: "90mm 移轴镜头", brand: "Canon", model: "TS-E 90mm", previewKey: "lens-shift" },
      { id: "lens-fisheye-8", name: "8mm 鱼眼镜头", brand: "Meike", model: "8mm", previewKey: "lens-fisheye" },
      { id: "lens-fisheye-15", name: "15mm 鱼眼镜头", brand: "Laowa", model: "15mm", previewKey: "lens-fisheye" },
      { id: "lens-tiltshift-45", name: "45mm 移轴镜头", brand: "Nikon", model: "PC-E 45mm", previewKey: "lens-shift" },
      { id: "lens-probe-24", name: "24mm 探针镜头", brand: "Laowa", model: "Probe 24mm", previewKey: "lens-macro" },
    ],
    focalLengths: [
      { id: "8mm", name: "8mm", previewKey: "focal-ultrawide" },
      { id: "10mm", name: "10mm", previewKey: "focal-ultrawide" },
      { id: "12mm", name: "12mm", previewKey: "focal-ultrawide" },
      { id: "14mm", name: "14mm", previewKey: "focal-ultrawide" },
      { id: "15mm", name: "15mm", previewKey: "focal-ultrawide" },
      { id: "16mm", name: "16mm", previewKey: "focal-ultrawide" },
      { id: "18mm", name: "18mm", previewKey: "focal-ultrawide" },
      { id: "20mm", name: "20mm", previewKey: "focal-wide" },
      { id: "21mm", name: "21mm", previewKey: "focal-wide" },
      { id: "24mm", name: "24mm", previewKey: "focal-wide" },
      { id: "25mm", name: "25mm", previewKey: "focal-wide" },
      { id: "28mm", name: "28mm", previewKey: "focal-wide" },
      { id: "30mm", name: "30mm", previewKey: "focal-wide" },
      { id: "32mm", name: "32mm", previewKey: "focal-wide" },
      { id: "35mm", name: "35mm", previewKey: "focal-wide" },
      { id: "40mm", name: "40mm", previewKey: "focal-normal" },
      { id: "45mm", name: "45mm", previewKey: "focal-normal" },
      { id: "50mm", name: "50mm", previewKey: "focal-normal" },
      { id: "55mm", name: "55mm", previewKey: "focal-normal" },
      { id: "58mm", name: "58mm", previewKey: "focal-normal" },
      { id: "65mm", name: "65mm", previewKey: "focal-normal" },
      { id: "70mm", name: "70mm", previewKey: "focal-normal" },
      { id: "75mm", name: "75mm", previewKey: "focal-portrait" },
      { id: "85mm", name: "85mm", previewKey: "focal-portrait" },
      { id: "90mm", name: "90mm", previewKey: "focal-portrait" },
      { id: "100mm", name: "100mm", previewKey: "focal-portrait" },
      { id: "105mm", name: "105mm", previewKey: "focal-portrait" },
      { id: "110mm", name: "110mm", previewKey: "focal-portrait" },
      { id: "120mm", name: "120mm", previewKey: "focal-portrait" },
      { id: "125mm", name: "125mm", previewKey: "focal-tele" },
      { id: "135mm", name: "135mm", previewKey: "focal-tele" },
      { id: "140mm", name: "140mm", previewKey: "focal-tele" },
      { id: "150mm", name: "150mm", previewKey: "focal-tele" },
      { id: "160mm", name: "160mm", previewKey: "focal-tele" },
      { id: "180mm", name: "180mm", previewKey: "focal-tele" },
      { id: "200mm", name: "200mm", previewKey: "focal-tele" },
      { id: "210mm", name: "210mm", previewKey: "focal-tele" },
      { id: "240mm", name: "240mm", previewKey: "focal-super-tele" },
      { id: "280mm", name: "280mm", previewKey: "focal-super-tele" },
      { id: "300mm", name: "300mm", previewKey: "focal-super-tele" },
    ],
    apertures: [
      { id: "f0.7", name: "f/0.7", previewKey: "aperture-open" },
      { id: "f1", name: "f/1", previewKey: "aperture-open" },
      { id: "f1.2", name: "f/1.2", previewKey: "aperture-open" },
      { id: "f1.4", name: "f/1.4", previewKey: "aperture-open" },
      { id: "f1.8", name: "f/1.8", previewKey: "aperture-open" },
      { id: "f2", name: "f/2", previewKey: "aperture-open" },
      { id: "f2.8", name: "f/2.8", previewKey: "aperture-open" },
      { id: "f3.5", name: "f/3.5", previewKey: "aperture-mid" },
      { id: "f4", name: "f/4", previewKey: "aperture-mid" },
      { id: "f5.6", name: "f/5.6", previewKey: "aperture-mid" },
      { id: "f6.3", name: "f/6.3", previewKey: "aperture-mid" },
      { id: "f8", name: "f/8", previewKey: "aperture-mid" },
      { id: "f9.5", name: "f/9.5", previewKey: "aperture-mid" },
      { id: "f11", name: "f/11", previewKey: "aperture-closed" },
      { id: "f13", name: "f/13", previewKey: "aperture-closed" },
      { id: "f16", name: "f/16", previewKey: "aperture-closed" },
      { id: "f18", name: "f/18", previewKey: "aperture-closed" },
      { id: "f22", name: "f/22", previewKey: "aperture-closed" },
      { id: "f25", name: "f/25", previewKey: "aperture-closed" },
      { id: "f32", name: "f/32", previewKey: "aperture-closed" },
      { id: "f36", name: "f/36", previewKey: "aperture-closed" },
      { id: "f45", name: "f/45", previewKey: "aperture-closed" },
      { id: "f56", name: "f/56", previewKey: "aperture-closed" },
      { id: "f64", name: "f/64", previewKey: "aperture-closed" },
    ],
    initial: {
      camera: "camera-standard",
      lens: "lens-prime",
      focalLength: "50mm",
      aperture: "f2.8",
      enabled: false,
    },
  };

  const STYLE_CATEGORIES = new Set(["真人", "2D", "3D"]);
  const RECENT_KINDS = new Set(["filter", "function", "style", "customStyle", "customPreset", "camera"]);
  const cameraOptionSets = {
    camera: new Set(CAMERA_CATALOG.cameras.map((item) => item.id)),
    lens: new Set(CAMERA_CATALOG.lenses.map((item) => item.id)),
    focalLength: new Set(CAMERA_CATALOG.focalLengths.map((item) => item.id)),
    aperture: new Set(CAMERA_CATALOG.apertures.map((item) => item.id)),
  };

  function trimString(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function normalizedBlocks(value) {
    const normalized = value.replace(/\r\n?/g, "\n").trim();
    return normalized ? normalized.split(/\n[ \t]*\n/).map((block) => block.trim()) : [];
  }

  function hasCompleteBlock(current, fragment) {
    const currentBlocks = normalizedBlocks(current);
    const fragmentBlocks = normalizedBlocks(fragment);
    if (!fragmentBlocks.length) return false;
    for (let start = 0; start < currentBlocks.length; start += 1) {
      for (let end = start; end < currentBlocks.length; end += 1) {
        if (currentBlocks.slice(start, end + 1).join("\n\n") === fragmentBlocks.join("\n\n")) return true;
      }
    }
    return false;
  }

  function appendPrompt(current, fragment) {
    const prompt = trimString(current);
    const addition = trimString(fragment);
    if (!addition) return prompt;
    if (!prompt) return addition;
    if (hasCompleteBlock(prompt, addition)) return prompt;
    return `${prompt}\n\n${addition}`;
  }

  function buildCustomPresetPrompt(prefix, suffix) {
    const parts = [trimString(prefix), trimString(suffix)].filter(Boolean);
    return parts.join("\n\n");
  }

  function findCameraOption(group, id) {
    return CAMERA_CATALOG[group].find((item) => item.id === id);
  }

  function cameraPrompt(selection) {
    if (!selection || selection.enabled !== true) return "";
    const camera = findCameraOption("cameras", selection.camera);
    const lens = findCameraOption("lenses", selection.lens);
    const focalLength = findCameraOption("focalLengths", selection.focalLength);
    const aperture = findCameraOption("apertures", selection.aperture);
    if (!camera || !lens || !focalLength || !aperture) return "";
    return `摄影表现参考：${camera.name}，搭配${lens.name}，焦距 ${focalLength.name}，光圈 ${aperture.name}。`;
  }

  function validateCustomPresets(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const output = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const id = trimString(item.id);
      const name = trimString(item.name);
      const prefix = trimString(item.prefix);
      const suffix = trimString(item.suffix);
      if (!id || seen.has(id) || !name || (!prefix && !suffix)) continue;
      seen.add(id);
      output.push({ id, name, prefix, suffix });
    }
    return output;
  }

  function validateCustomStyles(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const output = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const id = trimString(item.id);
      const name = trimString(item.name);
      const category = trimString(item.category);
      const prompt = trimString(item.prompt);
      if (!id || seen.has(id) || !name || !STYLE_CATEGORIES.has(category) || !prompt) continue;
      seen.add(id);
      output.push({ id, name, category, prompt });
    }
    return output;
  }

  function validateFavorites(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    return value.reduce((output, item) => {
      const id = trimString(item);
      if (id && !seen.has(id)) {
        seen.add(id);
        output.push(id);
      }
      return output;
    }, []);
  }

  function validateRecents(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const output = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const id = trimString(item.id);
      const kind = trimString(item.kind);
      const usedAt = item.usedAt;
      const key = `${kind}:${id}`;
      if (!id || !RECENT_KINDS.has(kind) || !Number.isFinite(usedAt) || usedAt <= 0 || seen.has(key)) continue;
      seen.add(key);
      output.push({ id, kind, usedAt });
    }
    return output;
  }

  function validateCameraSets(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    const output = [];
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const id = trimString(item.id);
      const name = trimString(item.name);
      const camera = trimString(item.camera);
      const lens = trimString(item.lens);
      const focalLength = trimString(item.focalLength);
      const aperture = trimString(item.aperture);
      if (!id || seen.has(id) || !name || !cameraOptionSets.camera.has(camera) || !cameraOptionSets.lens.has(lens)
        || !cameraOptionSets.focalLength.has(focalLength) || !cameraOptionSets.aperture.has(aperture) || typeof item.enabled !== "boolean") continue;
      seen.add(id);
      output.push({ id, name, camera, lens, focalLength, aperture, enabled: item.enabled });
    }
    return output;
  }

  const api = {
    STORAGE_KEYS,
    FILTER_CATALOG,
    FUNCTION_CATALOG,
    STYLE_CATALOG,
    CAMERA_CATALOG,
    appendPrompt,
    buildCustomPresetPrompt,
    cameraPrompt,
    validateCustomPresets,
    validateCustomStyles,
    validateFavorites,
    validateRecents,
    validateCameraSets,
  };
  global.__jsbImageControlPolicy = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
