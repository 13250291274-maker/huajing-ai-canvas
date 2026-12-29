(function installImageControlPanel(global) {
  "use strict";

  const document = global.document;
  const policy = global.__jsbImageControlPolicy;
  if (!policy) throw new Error("imageControlPolicy.js 未加载");

  const STORAGE_KEYS = policy.STORAGE_KEYS;
  const NAVIGATION = {
    main: [
      { id: "character", label: "角色设计", icon: "👤" },
      { id: "styles", label: "风格库", icon: "🎨" },
      { id: "presets", label: "预设", icon: "▦" },
      { id: "camera", label: "摄像机控制", icon: "📷" },
    ],
    presets: [{ id: "filter", label: "滤镜" }, { id: "function", label: "功能" }, { id: "custom", label: "自定义" }],
    styles: [
      { id: "plaza", label: "风格广场" },
      { id: "mine", label: "我的风格" },
      { id: "favorites", label: "我的收藏" },
      { id: "recent", label: "最近使用" },
    ],
    styleCategories: [
      { id: "all", label: "全部" },
      { id: "真人", label: "真人风格" },
      { id: "2D", label: "2D风格" },
      { id: "3D", label: "3D风格" },
    ],
    presetCategories: [
      { id: "favorites", label: "收藏" },
      { id: "all", label: "全部" },
      { id: "general", label: "通用" },
      { id: "portrait", label: "人像质感" },
    ],
  };
  const GROUP_VALIDATORS = {
    customPresets: policy.validateCustomPresets,
    customStyles: policy.validateCustomStyles,
    favorites: policy.validateFavorites,
    recents: policy.validateRecents,
    cameraSets: policy.validateCameraSets,
  };
  const GROUP_LABELS = {
    customPresets: "自定义预设",
    customStyles: "我的风格",
    favorites: "收藏",
    recents: "最近使用记录",
    cameraSets: "摄影机组合",
  };
  const PREVIEW_IMAGES = {
    comparison: "assets/image-controls/comparison-scene.webp",
    character: "assets/image-controls/camera-style-reference.webp",
    filter: "assets/image-controls/filter-gallery-reference.webp",
  };
  const PREVIEW_IMAGE_BY_KEY = {
    "style-underwater-portrait": "assets/image-controls/style-underwater.webp",
  };
  const PREVIEW_TILE_BY_KEY = {
    "custom-真人": 0,
    "custom-2D": 1,
    "custom-3D": 4,
  };
  const PREVIEW_ATLAS_DEFAULT = {
    source: "assets/image-controls/style-gallery-contact-sheet.webp",
    columns: 5,
    rows: 4,
    aspect: 1402 / 1122,
  };
  const STYLE_GALLERY_ATLAS = {
    source: "assets/image-controls/style-gallery-landscape.webp",
    columns: 4,
    rows: 5,
    aspect: 3 / 2,
  };
  const ILLUSTRATION_GALLERY_ATLAS = {
    source: "assets/image-controls/style-gallery-illustration.webp",
    columns: 4,
    rows: 4,
    aspect: 3 / 2,
  };
  const CINEMA_GALLERY_ATLAS = {
    source: "assets/image-controls/style-gallery-cinema.webp",
    columns: 4,
    rows: 4,
    aspect: 3 / 2,
  };
  const ILLUSTRATION_GALLERY_ATLAS_2 = {
    source: "assets/image-controls/style-gallery-illustration-2.webp",
    columns: 4,
    rows: 4,
    aspect: 3 / 2,
  };
  const FUNCTION_GALLERY_ATLAS = {
    source: "assets/image-controls/function-gallery-atlas.webp",
    columns: 4,
    rows: 4,
    aspect: 3 / 2,
  };
  const RENDER_GALLERY_ATLAS = {
    source: "assets/image-controls/style-gallery-3d.webp",
    columns: 3,
    rows: 4,
    aspect: 3 / 2,
  };
  const PREVIEW_ATLAS_BY_KEY = {
    "style-natural-portrait": { ...STYLE_GALLERY_ATLAS, tile: 0 },
    "style-editorial": { ...STYLE_GALLERY_ATLAS, tile: 7 },
    "style-portrait-soft-light": { ...FUNCTION_GALLERY_ATLAS, tile: 4 },
    "style-portrait-film": { ...STYLE_GALLERY_ATLAS, tile: 2 },
    "style-portrait-monochrome": { ...STYLE_GALLERY_ATLAS, tile: 6 },
    "style-portrait-documentary": { ...STYLE_GALLERY_ATLAS, tile: 5 },
    "style-portrait-beauty": { ...FUNCTION_GALLERY_ATLAS, tile: 14 },
    "style-portrait-classic": { ...STYLE_GALLERY_ATLAS, tile: 3 },
    "style-windowlight-portrait": { ...STYLE_GALLERY_ATLAS, tile: 0 },
    "style-night-flash-street": { ...STYLE_GALLERY_ATLAS, tile: 1 },
    "style-outdoor-backlit": { ...STYLE_GALLERY_ATLAS, tile: 4 },
    "style-sports-action-portrait": { ...PREVIEW_ATLAS_DEFAULT, tile: 5 },
    "style-travel-environment-portrait": { ...STYLE_GALLERY_ATLAS, tile: 4 },
    "style-watercolor": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 0 },
    "style-flat-illustration": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 1 },
    "style-ink-line": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 2 },
    "style-gouache": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 3 },
    "style-pastel": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 4 },
    "style-anime-cel": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 5 },
    "style-paper-cut": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 6 },
    "style-woodcut-print": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 7 },
    "style-retro-comic-halftone": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 8 },
    "style-colored-pencil-storybook": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 9 },
    "style-editorial-collage": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 10 },
    "style-pixel-art": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 11 },
    "style-isometric-infographic": { ...ILLUSTRATION_GALLERY_ATLAS, tile: 12 },
    "style-stylized-3d": { ...RENDER_GALLERY_ATLAS, tile: 0 },
    "style-miniature-diorama": { ...RENDER_GALLERY_ATLAS, tile: 0 },
    "style-hard-surface-mechanical": { ...RENDER_GALLERY_ATLAS, tile: 1 },
    "style-plush-toy": { ...RENDER_GALLERY_ATLAS, tile: 2 },
    "style-voxel-block": { ...RENDER_GALLERY_ATLAS, tile: 3 },
    "style-poured-resin": { ...RENDER_GALLERY_ATLAS, tile: 4 },
    "style-volumetric-fantasy": { ...RENDER_GALLERY_ATLAS, tile: 5 },
    "style-product-render": { ...RENDER_GALLERY_ATLAS, tile: 7 },
    "style-clay-render": { ...RENDER_GALLERY_ATLAS, tile: 10 },
    "style-glass-render": { ...RENDER_GALLERY_ATLAS, tile: 4 },
    "style-ceramic-render": { ...RENDER_GALLERY_ATLAS, tile: 6 },
    "style-low-poly": { ...RENDER_GALLERY_ATLAS, tile: 9 },
    "style-soft-product": { ...RENDER_GALLERY_ATLAS, tile: 11 },
    "style-series-natural": { ...CINEMA_GALLERY_ATLAS, tile: 0 },
    "style-neon-street": { ...CINEMA_GALLERY_ATLAS, tile: 1 },
    "style-hong-kong-retro": { ...CINEMA_GALLERY_ATLAS, tile: 2 },
    "style-french-new-wave": { ...CINEMA_GALLERY_ATLAS, tile: 3 },
    "style-western-cinema": { ...CINEMA_GALLERY_ATLAS, tile: 4 },
    "style-wuxia-cinema": { ...CINEMA_GALLERY_ATLAS, tile: 5 },
    "style-cyberpunk-portrait": { ...CINEMA_GALLERY_ATLAS, tile: 6 },
    "style-70s-film": { ...CINEMA_GALLERY_ATLAS, tile: 7 },
    "style-studio-editorial": { ...CINEMA_GALLERY_ATLAS, tile: 8 },
    "style-sports-highspeed": { ...CINEMA_GALLERY_ATLAS, tile: 9 },
    "style-travel-documentary": { ...CINEMA_GALLERY_ATLAS, tile: 10 },
    "style-rainy-drama": { ...CINEMA_GALLERY_ATLAS, tile: 11 },
    "style-summer-romance": { ...CINEMA_GALLERY_ATLAS, tile: 12 },
    "style-beauty-campaign": { ...CINEMA_GALLERY_ATLAS, tile: 13 },
    "style-noir-portrait": { ...CINEMA_GALLERY_ATLAS, tile: 14 },
    "style-instant-film": { ...CINEMA_GALLERY_ATLAS, tile: 15 },
    "style-japanese-manga": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 0 },
    "style-gongbi": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 1 },
    "style-classical-oil": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 2 },
    "style-medieval-illumination": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 3 },
    "style-vaporwave": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 4 },
    "style-pop-art": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 5 },
    "style-crayon-doodle": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 6 },
    "style-chalk-pastel": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 7 },
    "style-cyanotype-botanical": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 8 },
    "style-ukiyo-e": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 9 },
    "style-architectural-sketch": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 10 },
    "style-vintage-picturebook": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 11 },
    "style-paper-sculpture": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 12 },
    "style-comic-storyboard": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 13 },
    "style-sci-fi-concept": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 14 },
    "style-minimal-geometry": { ...ILLUSTRATION_GALLERY_ATLAS_2, tile: 15 },
    "function-hd-retouch": { ...FUNCTION_GALLERY_ATLAS, tile: 14 },
    "function-product-photo": { ...FUNCTION_GALLERY_ATLAS, tile: 1 },
    "function-ecommerce-poster": { ...FUNCTION_GALLERY_ATLAS, tile: 2 },
    "function-text-repair": { ...FUNCTION_GALLERY_ATLAS, tile: 3 },
    "function-natural-skin": { ...FUNCTION_GALLERY_ATLAS, tile: 0 },
    "function-portrait-light": { ...FUNCTION_GALLERY_ATLAS, tile: 4 },
    "function-panorama": { ...FUNCTION_GALLERY_ATLAS, tile: 5 },
    "function-character-sheet": { ...FUNCTION_GALLERY_ATLAS, tile: 6 },
    "function-storyboard": { ...FUNCTION_GALLERY_ATLAS, tile: 7 },
    "function-prop-sheet": { ...FUNCTION_GALLERY_ATLAS, tile: 13 },
  };
  const CAMERA_FIELDS = [
    { key: "camera", label: "相机", catalog: "cameras" },
    { key: "lens", label: "镜头", catalog: "lenses" },
    { key: "focalLength", label: "焦距", catalog: "focalLengths" },
    { key: "aperture", label: "光圈", catalog: "apertures" },
  ];

  let activeNodeId = "";
  let mainTab = "presets";
  let presetTab = "filter";
  let presetCategory = "all";
  let styleTab = "plaza";
  let styleCategory = "all";
  let searchText = "";
  let customPresetDraft = null;
  let panel = null;
  let mainNav = null;
  let titleElement = null;
  let subNav = null;
  let searchArea = null;
  let body = null;
  let statusElement = null;
  let subtitle = null;
  let cameraSetSelect = null;
  let idCounter = 0;
  let cameraSelection = { ...policy.CAMERA_CATALOG.initial };
  let cameraCategory = "camera";
  let cameraSearchText = { camera: "", lens: "", focalLength: "", aperture: "" };
  let cameraSetsExpanded = false;
  let data = { customPresets: [], customStyles: [], favorites: [], recents: [], cameraSets: [] };

  function element(tag, className = "", text = "") {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  function createButton(label, className, callback) {
    const button = element("button", className, label);
    button.type = "button";
    button.addEventListener("click", callback);
    return button;
  }

  function setStatus(message, isError = false) {
    if (!statusElement) return;
    statusElement.textContent = message;
    statusElement.setAttribute("data-tone", isError ? "error" : "info");
  }

  function nodeIdOf(card) {
    const node = card?.closest?.(".react-flow__node");
    return node?.getAttribute?.("data-id") || node?.getAttribute?.("data-nodeid") || "";
  }

  const PREVIEW_FILTER_KEYS = new Set([
    "preset",
    ...policy.FILTER_CATALOG.map((item) => item.previewKey),
    ...policy.FUNCTION_CATALOG.map((item) => item.previewKey),
    ...policy.STYLE_CATALOG.map((item) => item.previewKey),
    ...Object.values(policy.CAMERA_CATALOG).filter(Array.isArray).flat().map((item) => item.previewKey),
    "custom-真人", "custom-2D", "custom-3D",
  ]);

  function previewSource(item = {}) {
    return PREVIEW_IMAGE_BY_KEY[item.previewKey] || PREVIEW_IMAGES[item.previewRole] || PREVIEW_IMAGES.comparison;
  }

  function imageElement(item, className, alt) {
    const key = String(item.previewKey || "");
    const atlas = PREVIEW_ATLAS_BY_KEY[key] || PREVIEW_ATLAS_DEFAULT;
    const tile = atlas.tile ?? (Number.isInteger(item.previewTile) ? item.previewTile : PREVIEW_TILE_BY_KEY[key]);
    if (Number.isInteger(tile)) {
      const preview = element("span", `${className} image-control-panel__sprite-preview`);
      const column = tile % atlas.columns;
      const row = Math.floor(tile / atlas.columns);
      preview.setAttribute("role", "img");
      preview.setAttribute("aria-label", alt);
      preview.setAttribute("data-preview-tile", String(tile));
      preview.style.backgroundImage = `url("${atlas.source}")`;
      const frameHeight = className.includes("__thumbnail") ? 9 / 16 : 3 / 4;
      const tileAspect = (atlas.aspect * atlas.rows) / atlas.columns;
      const scale = Math.max(1, tileAspect * frameHeight);
      const tileHeight = scale / tileAspect;
      const horizontalPosition = (scale * (column + 0.5) - 0.5) / (atlas.columns * scale - 1);
      const verticalPosition = (row * tileHeight - (frameHeight - tileHeight) / 2) / (atlas.rows * tileHeight - frameHeight);
      preview.style.backgroundSize = `${atlas.columns * scale * 100}% auto`;
      preview.style.backgroundPosition = `${horizontalPosition * 100}% ${verticalPosition * 100}%`;
      return preview;
    }
    const image = element("img", className);
    const source = previewSource(item);
    image.src = source;
    image.setAttribute("src", source);
    image.alt = alt;
    image.loading = "lazy";
    image.decoding = "async";
    image.setAttribute("data-preview-image", item.previewRole === "character" ? "character-reference" : "comparison-scene");
    if (PREVIEW_FILTER_KEYS.has(key)) image.setAttribute("data-preview-key", key);
    return image;
  }

  function renderScenePreview(label, item = {}, className = "") {
    const figure = element("figure", `image-control-panel__scene-preview ${className}`.trim());
    figure.append(
      imageElement(item, "image-control-panel__scene-image", item.previewRole === "character" ? "人物摄影样片预览" : "摄影样片预览"),
      element("figcaption", "image-control-panel__scene-caption", label),
    );
    return figure;
  }

  function isFavorite(id) {
    return data.favorites.includes(id);
  }

  function findCardForNode(nodeId) {
    const id = String(nodeId || "").trim();
    if (!id) return null;
    return [...document.querySelectorAll(".task-card")].find((card) => nodeIdOf(card) === id) || null;
  }

  function applyPromptToNode(nodeId, fragment) {
    const card = findCardForNode(nodeId);
    const input = card?.querySelector?.("textarea.task-prompt");
    if (!input || !String(fragment || "").trim()) return false;
    const setter = global.HTMLTextAreaElement
      && Object.getOwnPropertyDescriptor(global.HTMLTextAreaElement.prototype, "value")?.set;
    if (!setter) return false;
    setter.call(input, policy.appendPrompt(input.value, fragment));
    input.dispatchEvent(new global.Event("input", { bubbles: true }));
    input.dispatchEvent(new global.Event("change", { bubbles: true }));
    return true;
  }

  function storageData() {
    return { ...data };
  }

  async function loadStoredData() {
    try {
      const local = global.chrome?.storage?.local;
      if (!local?.get) throw new Error("本地存储不可用");
      const keys = Object.values(STORAGE_KEYS);
      const stored = await local.get(keys);
      const values = stored || {};
      data = {
        customPresets: GROUP_VALIDATORS.customPresets(values[STORAGE_KEYS.customPresets]),
        customStyles: GROUP_VALIDATORS.customStyles(values[STORAGE_KEYS.customStyles]),
        favorites: GROUP_VALIDATORS.favorites(values[STORAGE_KEYS.favorites]),
        recents: GROUP_VALIDATORS.recents(values[STORAGE_KEYS.recents]),
        cameraSets: GROUP_VALIDATORS.cameraSets(values[STORAGE_KEYS.cameraSets]),
      };
      setStatus("");
    } catch (error) {
      data = { customPresets: [], customStyles: [], favorites: [], recents: [], cameraSets: [] };
      setStatus(`本地设置读取失败：${error?.message || error}`, true);
    }
    return storageData();
  }

  async function saveGroup(group, { quiet = false } = {}) {
    const local = global.chrome?.storage?.local;
    const key = STORAGE_KEYS[group];
    if (!key || !local?.set) {
      setStatus("本地保存不可用", true);
      return false;
    }
    try {
      data[group] = GROUP_VALIDATORS[group](data[group]);
      await local.set({ [key]: data[group] });
      if (!quiet) setStatus(`${GROUP_LABELS[group]}已保存`);
      return true;
    } catch (error) {
      setStatus(`${GROUP_LABELS[group]}保存失败：${error?.message || error}`, true);
      return false;
    }
  }

  async function toggleFavorite(itemId) {
    data.favorites = isFavorite(itemId)
      ? data.favorites.filter((id) => id !== itemId)
      : [...data.favorites, itemId];
    await saveGroup("favorites");
    renderBody();
  }

  async function recordRecent(itemId, kind) {
    data.recents = [{ id: itemId, kind, usedAt: Date.now() }, ...data.recents.filter((item) => item.id !== itemId || item.kind !== kind)];
    await saveGroup("recents", { quiet: true });
  }

  function applyToActiveTask(prompt, recent) {
    if (!activeNodeId) {
      setStatus("请从任务卡打开影像控制面板", true);
      return false;
    }
    if (!applyPromptToNode(activeNodeId, prompt)) {
      setStatus("找不到当前任务卡或提示词输入框", true);
      return false;
    }
    setStatus("提示词已追加到当前任务");
    if (recent) void recordRecent(recent.id, recent.kind);
    return true;
  }

  function filtered(items) {
    const query = searchText.trim().toLocaleLowerCase();
    return items.filter((item) => !query || [item.name, item.category, item.prompt, item.prefix, item.suffix].join(" ").toLocaleLowerCase().includes(query));
  }

  function renderTabs(target, tabs, selected, onSelect, attrName) {
    const buttons = tabs.map((tab) => {
      const button = createButton(tab.label, "image-control-panel__tab", () => onSelect(tab.id));
      button.setAttribute(attrName, tab.id);
      button.setAttribute("aria-selected", String(selected === tab.id));
      if (selected === tab.id) button.classList.add("is-active");
      return button;
    });
    target.replaceChildren(...buttons);
  }

  function renderCameraSetSelect() {
    if (!cameraSetSelect) return;
    cameraSetSelect.replaceChildren();
    const defaultOption = element("option", "", "默认");
    defaultOption.value = "";
    cameraSetSelect.append(defaultOption);
    for (const item of data.cameraSets) {
      const option = element("option", "", item.name);
      option.value = item.id;
      cameraSetSelect.append(option);
    }
    const selected = data.cameraSets.find((item) => (
      CAMERA_FIELDS.every((field) => item[field.key] === cameraSelection[field.key])
      && item.enabled === cameraSelection.enabled
    ));
    cameraSetSelect.value = selected?.id || "";
  }

  function renderMainNav() {
    renderTabs(mainNav, NAVIGATION.main, mainTab, (id) => {
      mainTab = id;
      searchText = "";
      render();
    }, "data-main-tab");
  }

  function renderSubNav() {
    const tabs = mainTab === "presets" ? NAVIGATION.presets : mainTab === "styles" ? NAVIGATION.styles : [];
    subNav.hidden = tabs.length === 0;
    if (!tabs.length) {
      subNav.replaceChildren();
      return;
    }
    renderTabs(subNav, tabs, mainTab === "presets" ? presetTab : styleTab, (id) => {
      if (mainTab === "presets") presetTab = id;
      else styleTab = id;
      searchText = "";
      presetCategory = "all";
      styleCategory = "all";
      render();
    }, mainTab === "presets" ? "data-preset-tab" : "data-style-tab");
    if (mainTab === "styles" || (mainTab === "presets" && presetTab !== "custom")) {
      const search = element("input", "image-control-panel__search");
      search.type = "search";
      search.value = searchText;
      search.placeholder = mainTab === "styles" ? "搜索风格名称" : "搜索预设";
      search.setAttribute("aria-label", mainTab === "styles" ? "搜索风格名称" : "搜索预设");
      search.addEventListener("input", () => {
        searchText = search.value;
        renderBody();
      });
      subNav.append(search);
    }
  }

  function renderSearchArea() {
    searchArea.replaceChildren();
    searchArea.hidden = true;
    if (mainTab === "camera" || mainTab === "character") return;
    if (mainTab === "presets" && presetTab !== "custom") {
      const categoryNav = element("nav", "image-control-panel__category-nav");
      categoryNav.setAttribute("aria-label", "预设类别");
      const categories = presetTab === "filter"
        ? NAVIGATION.presetCategories
        : NAVIGATION.presetCategories.filter((item) => item.id === "favorites" || item.id === "all");
      renderTabs(categoryNav, categories, presetCategory, (id) => {
        presetCategory = id;
        renderSearchArea();
        renderBody();
      }, "data-preset-category");
      searchArea.append(categoryNav);
      searchArea.hidden = false;
    } else if (mainTab === "styles") {
      const categoryNav = element("nav", "image-control-panel__category-nav");
      categoryNav.setAttribute("aria-label", "风格类别");
      renderTabs(categoryNav, NAVIGATION.styleCategories, styleCategory, (id) => {
        styleCategory = id;
        renderSearchArea();
        renderBody();
      }, "data-style-category");
      searchArea.append(categoryNav);
      searchArea.hidden = false;
    }
  }

  function favoriteButton(item) {
    const active = isFavorite(item.id);
    const button = createButton(active ? "★" : "☆", "image-control-panel__favorite", () => void toggleFavorite(item.id));
    button.title = active ? "取消收藏" : "加入收藏";
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-pressed", String(active));
    return button;
  }

  function renderVisualCard(item, kind, { removable = false, prompt = item.prompt, previewKey = item.previewKey } = {}) {
    const card = element("article", "image-control-panel__card");
    if (isFavorite(item.id)) card.classList.add("has-favorite");
    const previewItem = { ...item, previewKey, ...(kind === "filter" ? { previewRole: "filter" } : {}) };
    const openPreview = createButton("", "image-control-panel__card-preview", () => {
      applyToActiveTask(prompt, { id: item.id, kind });
    });
    const image = imageElement(previewItem, "image-control-panel__thumbnail", `${item.name}预览`);
    openPreview.setAttribute("aria-label", `应用${item.name}`);
    openPreview.append(image);
    const name = element("strong", "image-control-panel__card-name", item.name);
    const overlay = element("span", "image-control-panel__card-overlay");
    overlay.append(name);
    const tools = element("div", "image-control-panel__card-tools");
    tools.append(favoriteButton(item));
    if (removable) {
      tools.append(createButton("删除", "image-control-panel__delete", () => void removeCustomItem(item, kind)));
    }
    card.append(openPreview, overlay, tools);
    return card;
  }

  function renderGrid(items, makeCard) {
    const grid = element("div", "image-control-panel__grid");
    items.forEach((item) => grid.append(makeCard(item)));
    return grid;
  }

  function emptyMessage(message) {
    return element("p", "image-control-panel__empty", message);
  }

  function renderCatalogView(catalog, kind) {
    let items = filtered(catalog);
    if (presetCategory === "favorites") items = items.filter((item) => isFavorite(item.id));
    else if (presetCategory === "general") items = items.filter((item) => item.category !== "人像质感");
    else if (presetCategory === "portrait") items = items.filter((item) => item.category === "人像质感");
    if (!items.length) body.append(emptyMessage(presetCategory === "favorites" ? "还没有收藏的内容" : "没有匹配的内容"));
    else body.append(renderGrid(items, (item) => renderVisualCard(item, kind)));
  }

  function renderCustomPresets() {
    const layout = element("section", "image-control-panel__custom-layout");
    const list = element("section", "image-control-panel__saved-list image-control-panel__custom-list");
    list.append(element("h3", "", "已保存预设"));
    const saved = filtered(data.customPresets);
    if (!saved.length) list.append(emptyMessage(data.customPresets.length ? "没有匹配的预设" : "还没有自定义预设"));
    else {
      for (const item of saved) {
        const row = element("div", "image-control-panel__custom-preset-row");
        const select = createButton(item.name, "image-control-panel__saved-select", () => {
          customPresetDraft = { ...item };
          renderBody();
        });
        select.setAttribute("aria-pressed", String(customPresetDraft?.id === item.id));
        row.append(select, favoriteButton(item));
        row.append(createButton("删除", "image-control-panel__delete", () => void removeCustomItem(item, "customPreset")));
        list.append(row);
      }
    }

    const form = element("section", "image-control-panel__editor image-control-panel__custom-editor");
    form.append(element("h3", "", customPresetDraft?.id ? "编辑预设" : "新建预设"));
    const draft = { id: "", name: "", prefix: "", suffix: "", ...(customPresetDraft || {}) };
    const name = element("input", "image-control-panel__field");
    name.type = "text";
    name.maxLength = 80;
    name.placeholder = "预设名称";
    name.value = draft.name;
    name.setAttribute("aria-label", "预设名称");
    const prefix = element("textarea", "image-control-panel__field");
    prefix.rows = 3;
    prefix.placeholder = "提示词前缀";
    prefix.value = draft.prefix;
    prefix.setAttribute("aria-label", "提示词前缀");
    const suffix = element("textarea", "image-control-panel__field");
    suffix.rows = 3;
    suffix.placeholder = "提示词后缀";
    suffix.value = draft.suffix;
    suffix.setAttribute("aria-label", "提示词后缀");
    for (const [field, key] of [[name, "name"], [prefix, "prefix"], [suffix, "suffix"]]) {
      field.addEventListener("input", () => {
        draft[key] = field.value;
        customPresetDraft = { ...draft };
      });
    }
    const nameLabel = element("label", "image-control-panel__field-label", "名称");
    const prefixLabel = element("label", "image-control-panel__field-label", "前缀");
    const suffixLabel = element("label", "image-control-panel__field-label", "后缀");
    nameLabel.append(name);
    prefixLabel.append(prefix);
    suffixLabel.append(suffix);
    const actions = element("div", "image-control-panel__custom-actions");
    actions.append(createButton("清空", "image-control-panel__quiet-button", () => {
      customPresetDraft = null;
      setStatus("");
      renderBody();
    }));
    actions.append(createButton("保存预设", "image-control-panel__primary", async () => {
      const record = {
        id: draft.id || createId("preset"),
        name: name.value.trim(),
        prefix: prefix.value.trim(),
        suffix: suffix.value.trim(),
      };
      const candidates = draft.id
        ? data.customPresets.map((item) => item.id === draft.id ? record : item)
        : [...data.customPresets, record];
      const next = policy.validateCustomPresets(candidates);
      if (next.length < data.customPresets.length || !next.some((item) => item.id === record.id)) {
        setStatus("请填写名称，并至少填写前缀或后缀", true);
        return;
      }
      data.customPresets = next;
      await saveGroup("customPresets");
      customPresetDraft = { ...record };
      renderBody();
    }));
    actions.append(createButton("应用到当前任务", "image-control-panel__primary", () => {
      const prompt = policy.buildCustomPresetPrompt(prefix.value, suffix.value);
      if (!prompt) {
        setStatus("请先填写提示词前缀或后缀", true);
        return;
      }
      const recent = draft.id ? { id: draft.id, kind: "customPreset" } : null;
      applyToActiveTask(prompt, recent);
    }));
    form.append(nameLabel, prefixLabel, suffixLabel, actions);
    layout.append(list, form);
    body.append(layout);
  }

  function allStyles() {
    return [
      ...policy.STYLE_CATALOG.map((item) => ({ ...item, kind: "style" })),
      ...data.customStyles.map((item) => ({
        ...item,
        kind: "customStyle",
        previewKey: `custom-${item.category}`,
        previewRole: item.category === "真人" ? "character" : undefined,
      })),
    ];
  }

  function stylesForTab() {
    const all = allStyles();
    if (styleTab === "mine") return all.filter((item) => item.kind === "customStyle");
    if (styleTab === "favorites") return all.filter((item) => isFavorite(item.id));
    if (styleTab === "recent") {
      const byKey = new Map(all.map((item) => [`${item.kind}:${item.id}`, item]));
      return data.recents.filter((recent) => recent.kind === "style" || recent.kind === "customStyle")
        .map((recent) => byKey.get(`${recent.kind}:${recent.id}`)).filter(Boolean);
    }
    return all.filter((item) => item.kind === "style");
  }

  function renderStyleEditor() {
    const form = element("section", "image-control-panel__editor");
    form.append(element("h3", "", "创建我的风格"));
    const name = element("input", "image-control-panel__field");
    name.type = "text";
    name.maxLength = 80;
    name.placeholder = "风格名称";
    name.setAttribute("aria-label", "风格名称");
    const category = element("select", "image-control-panel__field");
    for (const option of NAVIGATION.styleCategories.slice(1)) {
      const choice = element("option", "", option.label);
      choice.value = option.id;
      category.append(choice);
    }
    const prompt = element("textarea", "image-control-panel__field");
    prompt.rows = 4;
    prompt.placeholder = "输入风格提示词";
    prompt.setAttribute("aria-label", "风格提示词");
    const save = createButton("保存风格", "image-control-panel__primary", async () => {
      const record = { id: createId("style"), name: name.value.trim(), category: category.value, prompt: prompt.value.trim() };
      const next = policy.validateCustomStyles([...data.customStyles, record]);
      if (next.length === data.customStyles.length) {
        setStatus("请填写名称、类别和提示词", true);
        return;
      }
      data.customStyles = next;
      await saveGroup("customStyles");
      renderBody();
    });
    const nameLabel = element("label", "image-control-panel__field-label", "名称");
    const categoryLabel = element("label", "image-control-panel__field-label", "类别");
    const promptLabel = element("label", "image-control-panel__field-label", "提示词");
    nameLabel.append(name);
    categoryLabel.append(category);
    promptLabel.append(prompt);
    form.append(nameLabel, categoryLabel, promptLabel, save);
    return form;
  }

  function renderStyles() {
    const entries = filtered(stylesForTab()).filter((item) => styleCategory === "all" || item.category === styleCategory);
    if (!entries.length) body.append(emptyMessage(styleTab === "favorites" ? "还没有收藏的风格" : "没有匹配的风格"));
    else {
      body.append(renderGrid(entries, (item) => renderVisualCard(item, item.kind, {
        removable: item.kind === "customStyle",
      })));
    }
    if (styleTab === "mine") body.prepend(renderStyleEditor());
  }

  async function removeCustomItem(item, kind) {
    if (kind === "customPreset") {
      data.customPresets = data.customPresets.filter((candidate) => candidate.id !== item.id);
      data.favorites = data.favorites.filter((id) => id !== item.id);
      await saveGroup("customPresets");
      await saveGroup("favorites", { quiet: true });
    } else if (kind === "customStyle") {
      data.customStyles = data.customStyles.filter((candidate) => candidate.id !== item.id);
      data.favorites = data.favorites.filter((id) => id !== item.id);
      data.recents = data.recents.filter((recent) => recent.id !== item.id);
      await saveGroup("customStyles");
      await saveGroup("favorites", { quiet: true });
      await saveGroup("recents", { quiet: true });
    }
    if (kind === "customPreset" && customPresetDraft?.id === item.id) customPresetDraft = null;
    renderBody();
  }

  function createId(prefix) {
    const random = global.crypto?.randomUUID?.();
    idCounter += 1;
    return `${prefix}-${random || `${Date.now().toString(36)}-${idCounter.toString(36)}`}`;
  }

  function renderCharacterView() {
    const layout = element("section", "image-control-panel__character-layout");
    const preview = renderScenePreview("人物造型摄影样片", { previewRole: "character" }, "image-control-panel__scene-preview--portrait");
    const editor = element("section", "image-control-panel__editor image-control-panel__character-editor");
    editor.append(element("h3", "", "角色设定提示词"));
    const prompt = element("textarea", "image-control-panel__field");
    prompt.rows = 5;
    prompt.value = "角色设计：塑造具有清晰辨识度且前后一致的原创角色，明确发型、服饰、配色、材质与气质，保留自然体态和细节层次。";
    prompt.placeholder = "描述发型、服饰、配色和角色气质";
    prompt.setAttribute("aria-label", "角色设定提示词");
    const apply = createButton("追加到当前任务", "image-control-panel__primary", () => applyToActiveTask(prompt.value));
    prompt.addEventListener("input", () => { apply.disabled = !prompt.value.trim(); });
    editor.append(
      element("p", "image-control-panel__note", "人物摄影样片仅用于本地界面预览；此处只会把文字提示词追加到当前任务。"),
      prompt,
      apply,
    );
    layout.append(preview, editor);
    body.append(layout);
  }

  function renderCameraView() {
    const controls = element("section", "image-control-panel__camera-controls");
    const enabledLabel = element("label", "image-control-panel__switch");
    const enabled = element("input");
    enabled.type = "checkbox";
    enabled.checked = cameraSelection.enabled === true;
    enabledLabel.append(enabled, element("span", "", "启用摄影参数描述"));

    const preview = renderScenePreview("当前摄影参数的样片预览", { previewKey: "camera", previewRole: "character" }, "image-control-panel__scene-preview--camera");
    const selectedCamera = policy.CAMERA_CATALOG.cameras.find((item) => item.id === cameraSelection.camera);
    const selectedLens = policy.CAMERA_CATALOG.lenses.find((item) => item.id === cameraSelection.lens);
    const selectedFocalLength = policy.CAMERA_CATALOG.focalLengths.find((item) => item.id === cameraSelection.focalLength);
    const selectedAperture = policy.CAMERA_CATALOG.apertures.find((item) => item.id === cameraSelection.aperture);
    preview.setAttribute("data-camera", cameraSelection.camera);
    preview.setAttribute("data-lens", cameraSelection.lens);
    preview.setAttribute("data-focal-length", cameraSelection.focalLength);
    preview.setAttribute("data-aperture", cameraSelection.aperture);
    preview.setAttribute("data-camera-look", selectedCamera?.previewKey || "camera-neutral");
    preview.setAttribute("data-lens-look", selectedLens?.previewKey || "lens-standard");
    preview.setAttribute("data-focal-look", selectedFocalLength?.previewKey || "focal-normal");
    preview.setAttribute("data-aperture-look", selectedAperture?.previewKey || "aperture-mid");

    const selections = element("div", "image-control-panel__camera-selections");
    selections.setAttribute("aria-label", "当前摄影参数");
    for (const field of CAMERA_FIELDS) {
      const option = policy.CAMERA_CATALOG[field.catalog].find((item) => item.id === cameraSelection[field.key]);
      const chip = element("span", "image-control-panel__camera-chip");
      chip.title = `${field.label}：${option?.name || "未选择"}`;
      chip.append(element("span", "", field.label), element("strong", "", option?.name || "未选择"));
      selections.append(chip);
    }

    const cameraTabs = element("nav", "image-control-panel__camera-tabs");
    cameraTabs.setAttribute("aria-label", "摄影参数类别");
    renderTabs(cameraTabs, CAMERA_FIELDS.map(({ key, label }) => ({ id: key, label })), cameraCategory, (id) => {
      cameraCategory = id;
      renderBody();
    }, "data-camera-category");
    cameraTabs.querySelectorAll("[data-camera-category]").forEach((button) => {
      button.setAttribute("data-camera-category-tab", button.getAttribute("data-camera-category"));
    });

    const activeField = CAMERA_FIELDS.find((field) => field.key === cameraCategory) || CAMERA_FIELDS[0];
    const options = policy.CAMERA_CATALOG[activeField.catalog];
    const optionList = element("div", "image-control-panel__camera-options");
    optionList.setAttribute("role", "group");
    optionList.setAttribute("aria-label", activeField.label);
    optionList.setAttribute("data-camera-category", activeField.key);
    const query = String(cameraSearchText[activeField.key] || "").trim().toLocaleLowerCase();
    const visibleOptions = options.filter((option) => !query || [option.brand, option.model, option.name].filter(Boolean).join(" ").toLocaleLowerCase().includes(query));
    const search = element("input", "image-control-panel__camera-search");
    search.type = "search";
    search.value = cameraSearchText[activeField.key] || "";
    search.placeholder = `搜索${activeField.label}品牌、型号或参数`;
    search.setAttribute("aria-label", `${activeField.label}搜索`);
    search.addEventListener("input", () => {
      cameraSearchText = { ...cameraSearchText, [activeField.key]: search.value };
      renderBody();
      const nextSearch = panel?.querySelector?.(".image-control-panel__camera-search");
      if (typeof nextSearch?.focus === "function") {
        nextSearch.focus();
        const cursor = String(nextSearch.value || "").length;
        nextSearch.setSelectionRange?.(cursor, cursor);
      }
    });
    const matchCount = element("span", "image-control-panel__camera-match-count", `匹配 ${visibleOptions.length} / ${options.length}`);
    const searchRow = element("div", "image-control-panel__camera-search-row");
    searchRow.append(search, matchCount);
    for (const option of visibleOptions) {
      const selected = cameraSelection[activeField.key] === option.id;
      const card = createButton("", "image-control-panel__camera-option", () => {
        cameraSelection = { ...cameraSelection, [activeField.key]: option.id };
        renderBody();
      });
      card.setAttribute("aria-pressed", String(selected));
      card.setAttribute("data-camera-option", option.id);
      const name = element("strong", "image-control-panel__camera-option-name", option.name);
      const marker = element("span", "image-control-panel__camera-option-marker", selected ? "✓" : "");
      if (activeField.key === "camera" || activeField.key === "lens") {
        const thumb = imageElement({ ...option, previewRole: "character" }, "image-control-panel__camera-option-thumb", `${option.name}样片`);
        thumb.setAttribute("aria-hidden", "true");
        card.append(thumb);
      }
      card.append(name, marker);
      optionList.append(card);
    }
    if (!visibleOptions.length) optionList.append(emptyMessage(`没有匹配的${activeField.label}，请换个品牌或型号`));

    const promptText = policy.cameraPrompt(cameraSelection);
    enabled.addEventListener("change", () => {
      cameraSelection = { ...cameraSelection, enabled: enabled.checked };
      renderBody();
    });

    const actions = element("div", "image-control-panel__actions");
    const apply = createButton("追加摄像机提示词", "image-control-panel__primary", () => {
      const text = policy.cameraPrompt(cameraSelection);
      if (applyToActiveTask(text, { id: "camera-current", kind: "camera" })) void renderBody();
    });
    apply.disabled = !promptText;
    const defaultConfig = createButton("默认配置", "image-control-panel__quiet-button", () => {
      cameraSelection = { ...policy.CAMERA_CATALOG.initial, enabled: true };
      renderBody();
    });
    const reset = createButton("恢复初始设置", "image-control-panel__quiet-button", () => {
      cameraSelection = { ...policy.CAMERA_CATALOG.initial };
      renderBody();
    });
    actions.append(apply, defaultConfig, reset);
    const footerActions = element("div", "image-control-panel__camera-footer-actions");
    footerActions.append(enabledLabel, actions);
    const footer = element("div", "image-control-panel__camera-footer");
    footer.append(selections, footerActions);
    const setName = element("input", "image-control-panel__field");
    setName.type = "text";
    setName.maxLength = 80;
    setName.placeholder = "组合名称";
    setName.setAttribute("aria-label", "摄影组合名称");
    const saveSet = createButton("保存组合", "image-control-panel__quiet-button", async () => {
      const record = { id: createId("camera"), name: setName.value.trim(), ...cameraSelection };
      const next = policy.validateCameraSets([...data.cameraSets, record]);
      if (next.length === data.cameraSets.length) {
        setStatus("请填写摄影组合名称", true);
        return;
      }
      data.cameraSets = next;
      await saveGroup("cameraSets");
      renderBody();
    });
    const setEditor = element("div", "image-control-panel__set-editor image-control-panel__camera-set-editor");
    setEditor.append(setName, saveSet);

    const comboDetails = element("details", "image-control-panel__camera-sets");
    comboDetails.open = cameraSetsExpanded;
    comboDetails.addEventListener("toggle", () => { cameraSetsExpanded = comboDetails.open; });
    comboDetails.append(element("summary", "", `摄影组合（${data.cameraSets.length}）`), setEditor);
    const sets = element("section", "image-control-panel__saved-list image-control-panel__camera-saved-list");
    if (!data.cameraSets.length) sets.append(emptyMessage("还没有保存的摄影组合"));
    for (const item of data.cameraSets) {
      const row = element("div", "image-control-panel__saved-row image-control-panel__camera-saved-row");
      row.append(element("strong", "", item.name));
      row.append(createButton("载入", "image-control-panel__quiet-button", () => {
        cameraSelection = {
          camera: item.camera,
          lens: item.lens,
          focalLength: item.focalLength,
          aperture: item.aperture,
          enabled: item.enabled,
        };
        renderBody();
      }));
      row.append(createButton("删除", "image-control-panel__delete", async () => {
        data.cameraSets = data.cameraSets.filter((candidate) => candidate.id !== item.id);
        await saveGroup("cameraSets");
        renderBody();
      }));
      sets.append(row);
    }
    comboDetails.append(sets);
    controls.append(
      cameraTabs,
      searchRow,
      optionList,
      element("p", "image-control-panel__note image-control-panel__camera-note", "摄影参数仅生成提示词描述，不代表模型具有真实的相机参数控制能力。"),
      comboDetails,
      footer,
    );
    body.append(preview, controls);
  }

  function renderCustomPresetView() {
    renderCustomPresets();
  }

  function renderBody() {
    if (!body) return;
    body.replaceChildren();
    if (mainTab === "camera") renderCameraSetSelect();
    if (mainTab === "character") {
      renderCharacterView();
    } else if (mainTab === "presets") {
      if (presetTab === "custom") renderCustomPresetView();
      else renderCatalogView(presetTab === "filter" ? policy.FILTER_CATALOG : policy.FUNCTION_CATALOG, presetTab);
    } else if (mainTab === "styles") {
      renderStyles();
    } else {
      renderCameraView();
    }
  }

  function render() {
    if (!panel) return;
    const isGalleryView = mainTab === "presets" || mainTab === "styles";
    const isPresetGallery = mainTab === "presets" && presetTab !== "custom";
    panel.classList.toggle("jsb-dock-panel--wide", isGalleryView);
    panel.classList.toggle("is-style-gallery", mainTab === "styles");
    panel.classList.toggle("is-preset-gallery", isPresetGallery);
    panel.classList.toggle("is-custom-presets", mainTab === "presets" && presetTab === "custom");
    panel.classList.toggle("is-camera-view", mainTab === "camera");
    const canvasApp = document.querySelector(".canvas-app");
    canvasApp?.classList.toggle("is-image-controls-wide", isGalleryView);
    mainNav.hidden = isGalleryView || mainTab === "camera";
    if (cameraSetSelect) {
      cameraSetSelect.hidden = mainTab !== "camera";
      if (mainTab === "camera") renderCameraSetSelect();
    }
    titleElement.textContent = mainTab === "styles" ? "风格库"
      : mainTab === "presets" ? "预设"
        : mainTab === "camera" ? "摄像机控制" : "角色设计";
    subtitle.textContent = activeNodeId ? "将应用到当前生图任务" : "从任务卡打开以绑定目标任务";
    renderMainNav();
    renderSubNav();
    renderSearchArea();
    renderBody();
    if (statusElement) statusElement.textContent = statusElement.textContent || "";
  }

  function closePanel() {
    if (!panel) return;
    const oldPanel = panel;
    if (oldPanel.__jsbImageControlCleanup) oldPanel.__jsbImageControlCleanup();
    oldPanel.remove();
    panel = null;
    mainNav = null;
    subNav = null;
    searchArea = null;
    body = null;
    statusElement = null;
    subtitle = null;
    cameraSetSelect = null;
    activeNodeId = "";
    document.querySelector(".canvas-app")?.classList.remove("is-image-controls-wide");
    if (global.window?.__jsbUiSyncPanels) global.window.__jsbUiSyncPanels();
  }

  function createPanel() {
    const node = element("aside", "jsb-dock-panel image-control-panel");
    node.id = "jsb-image-control-panel";
    node.setAttribute("aria-label", "影像控制");
    const header = element("header");
    const titleGroup = element("div");
    titleElement = element("strong", "", "影像控制");
    titleGroup.append(titleElement);
    subtitle = element("span", "", "");
    titleGroup.append(subtitle);
    cameraSetSelect = element("select", "image-control-panel__camera-set-select");
    cameraSetSelect.setAttribute("aria-label", "摄影组合");
    cameraSetSelect.title = "选择摄影组合";
    cameraSetSelect.hidden = true;
    cameraSetSelect.addEventListener("change", () => {
      const selected = data.cameraSets.find((item) => item.id === cameraSetSelect.value);
      cameraSelection = selected
        ? {
          camera: selected.camera,
          lens: selected.lens,
          focalLength: selected.focalLength,
          aperture: selected.aperture,
          enabled: selected.enabled,
        }
        : { ...policy.CAMERA_CATALOG.initial, enabled: true };
      cameraCategory = "camera";
      renderBody();
    });
    const close = createButton("×", "image-control-panel__close", closePanel);
    close.title = "关闭影像控制";
    close.setAttribute("aria-label", "关闭影像控制");
    close.setAttribute("data-jsb-dock-close", "1");
    header.append(titleGroup, cameraSetSelect, close);

    mainNav = element("nav", "image-control-panel__main-tabs");
    mainNav.setAttribute("aria-label", "影像控制功能");
    subNav = element("nav", "image-control-panel__sub-tabs");
    subNav.setAttribute("aria-label", "分类");
    searchArea = element("div", "image-control-panel__tools");
    body = element("div", "image-control-panel__scroll");
    statusElement = element("div", "image-control-panel__status");
    statusElement.setAttribute("role", "status");
    statusElement.setAttribute("aria-live", "polite");
    node.append(header, mainNav, subNav, searchArea, body, statusElement);
    const onKeydown = (event) => { if (event.key === "Escape" && panel === node) closePanel(); };
    document.addEventListener("keydown", onKeydown);
    node.__jsbImageControlCleanup = () => document.removeEventListener("keydown", onKeydown);
    return node;
  }

  function closeOtherPanels(current) {
    document.querySelectorAll(".jsb-dock-panel, .material-library").forEach((other) => {
      if (other === current) return;
      const close = other.querySelector?.("[data-jsb-dock-close]");
      if (close) close.click();
      else other.remove();
    });
  }

  async function openForNode(nodeId, view = "presets") {
    const id = String(nodeId || "").trim();
    if (!id) return null;
    if (view === "character" && typeof global.window?.__jsbOpenPromptLibraryPanel === "function") {
      if (panel && panel.isConnected) closePanel();
      return global.window.__jsbOpenPromptLibraryPanel({
        targetNodeId: id,
        mode: "phrase-composer",
        categoryId: "retouch",
      });
    }
    activeNodeId = id;
    mainTab = NAVIGATION.main.some((tab) => tab.id === view) ? view : "presets";
    presetTab = "filter";
    presetCategory = "all";
    styleTab = "plaza";
    styleCategory = "all";
    searchText = "";
    customPresetDraft = null;
    cameraCategory = "camera";
    cameraSearchText = { camera: "", lens: "", focalLength: "", aperture: "" };
    if (!panel || !panel.isConnected) panel = createPanel();
    closeOtherPanels(panel);
    panel.setAttribute("data-node-id", id);
    document.body.append(panel);
    render();
    if (global.window?.__jsbUiSyncPanels) global.window.__jsbUiSyncPanels();
    setStatus("正在读取本地设置…");
    await loadStoredData();
    render();
    return panel;
  }

  function ensureButton(card) {
    const nodeId = nodeIdOf(card);
    const actions = card?.querySelector?.(".task-card__actions");
    if (!nodeId || !actions) return;
    actions.classList.add("has-image-control-buttons");
    const buttons = new Map();
    for (const button of actions.querySelectorAll("[data-jsb-image-control-button]")) {
      const entryId = button.getAttribute("data-image-control-entry");
      if (!NAVIGATION.main.some((entry) => entry.id === entryId) || buttons.has(entryId)) button.remove();
      else buttons.set(entryId, button);
    }
    for (const entry of NAVIGATION.main) {
      let button = buttons.get(entry.id);
      if (!button) {
        button = element("button", "icon-button nodrag jsb-image-control-button", entry.icon);
        button.type = "button";
        button.setAttribute("data-jsb-image-control-button", "1");
        button.setAttribute("data-image-control-entry", entry.id);
        button.setAttribute("aria-label", entry.label);
        button.title = `打开${entry.label}`;
        button.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          void openForNode(button.getAttribute("data-node-id"), button.getAttribute("data-image-control-entry"));
        });
        actions.append(button);
      }
      button.setAttribute("data-node-id", nodeId);
    }
  }

  function scan(context = {}) {
    const roots = Array.isArray(context.roots) ? context.roots : [];
    if (context.full || !roots.length) {
      document.querySelectorAll(".task-card").forEach(ensureButton);
      return;
    }
    for (const root of roots) {
      if (!root || typeof root.matches !== "function") continue;
      if (root.matches(".task-card")) ensureButton(root);
      else {
        const owner = root.closest?.(".task-card");
        if (owner) ensureButton(owner);
      }
      root.querySelectorAll?.(".task-card").forEach(ensureButton);
    }
  }

  function start() {
    const scheduler = global.__jsbDomScheduler;
    if (scheduler?.register) {
      scheduler.register("imageControlPanel", scan, { selectors: [".task-card"] });
      scan({ full: true });
      return;
    }
    scan({ full: true });
    if (global.MutationObserver && document.body) {
      const observer = new global.MutationObserver((records) => scan({ roots: records.flatMap((record) => [...record.addedNodes]) }));
      observer.observe(document.body, { childList: true, subtree: true });
    }
  }

  const api = {
    NAVIGATION,
    STORAGE_KEYS,
    scan,
    openForNode,
    loadStoredData,
    applyPromptToNode,
  };
  global.__jsbImageControlPanel = api;
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start, { once: true });
  else start();
})(globalThis);
