const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const recipeUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/creationRecipe.mjs")).href;
const serviceUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/services/recipeBatchService.mjs")).href;
const backupUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/storage/portableBackup.mjs")).href;

test("creationRecipe validates full config, rejects blobs/paths/tokens, and preserves raw custom prompts verbatim", async () => {
  const mod = await import(recipeUrl);
  const recipe = mod.validateCreationRecipe({
    recipeId: "recipe-1",
    name: "鞋子主图套娃",
    category: "包装",
    generation: {
      model: "nano-banana-pro",
      promptTemplate: "为{{产品名}}生成第{{序号}}张主图，卖点={{卖点}}，背景={{背景}}，原图={{原图名}}",
      negativePrompt: "low quality, watermark",
      aspectRatio: "3:4",
      aspectRatioEnabled: true,
      width: 1200,
      height: 1600,
      referenceStrength: 0.85,
      outputsPerItem: 2,
      fixedFavoriteRefs: [{ favoriteId: "fav-1", sha256: "a".repeat(64), strength: 0.65 }]
    },
    refinement: { enabled: true, mode: "grid", rows: 2, cols: 2, overlap: 64, prompt: "高清精修材质" },
    composition: { mode: "context", featherWidth: 32, blendOpacity: 0.9, preserveAlpha: false },
    exportPolicy: { mode: "directory", grouping: "by-product", includePrompts: true }
  });

  assert.equal(recipe.category, "包装");
  assert.equal(recipe.generation.model, "nano-banana-pro");
  assert.equal(recipe.generation.negativePrompt, "low quality, watermark");
  assert.equal(recipe.generation.width, 1200);
  assert.equal(recipe.generation.height, 1600);
  assert.equal(recipe.generation.referenceStrength, 0.85);
  assert.equal(recipe.generation.fixedFavoriteRefs[0].strength, 0.65);
  assert.equal(recipe.composition.mode, "context");
  assert.equal(recipe.composition.featherWidth, 32);
  assert.equal(recipe.composition.blendOpacity, 0.9);
  assert.equal(recipe.composition.preserveAlpha, false);

  assert.deepEqual(
    mod.extractPromptVariables(recipe.generation.promptTemplate),
    ["产品名", "序号", "卖点", "背景", "原图名"]
  );

  assert.equal(
    mod.renderRecipePrompt(recipe.generation.promptTemplate, {
      productName: "运动鞋",
      "卖点": "轻量化透气",
      "背景": "浅灰摄影棚",
      index: 1,
      sourceName: "shoe.png"
    }),
    "为运动鞋生成第1张主图，卖点=轻量化透气，背景=浅灰摄影棚，原图=shoe.png"
  );

  // Red line: custom prompts without {{...}} slots must pass through verbatim (including leading/trailing whitespace)
  const rawPrompt = "  studio product shot, minimalist white ceramic bottle, {not a slot}  ";
  assert.equal(mod.renderRecipePrompt(rawPrompt, { productName: "忽略" }), rawPrompt);

  assert.throws(() => mod.validateCreationRecipe({
    recipeId: "bad-1",
    name: "bad",
    generation: { promptTemplate: "C:\\Users\\secret\\a.png" }
  }), /绝对路径/);

  assert.throws(() => mod.validateCreationRecipe({
    recipeId: "bad-2",
    name: "bad",
    generation: { promptTemplate: "ok", accessToken: "secret-token" }
  }), /敏感凭证/);

  const json = mod.exportCreationRecipeJson(recipe);
  const imported = mod.importCreationRecipeJson(json, { newId: () => "recipe-imported", now: () => 999 });
  assert.equal(imported.recipeId, "recipe-imported");
  assert.equal(imported.category, "包装");
  assert.equal(imported.generation.model, "nano-banana-pro");
  assert.equal(imported.generation.negativePrompt, "low quality, watermark");
  assert.equal(imported.generation.width, 1200);
  assert.equal(imported.generation.height, 1600);
  assert.equal(imported.generation.referenceStrength, 0.85);
  assert.equal(imported.composition.featherWidth, 32);
  assert.equal(imported.composition.blendOpacity, 0.9);
});

test("builtin sample recipes provide 4 blank category templates without fabricated copy, and duplicate/legacy upgrade work", async () => {
  const mod = await import(recipeUrl);
  const samples = mod.createBuiltinSampleRecipes();
  assert.equal(samples.length, 4);
  assert.deepEqual(samples.map((s) => s.category), ["食品", "母婴", "包装", "节日大促"]);
  for (const sample of samples) {
    assert.equal(sample.isBuiltInSample, true);
    assert.equal(sample.generation.promptTemplate, "{{产品名}} {{卖点}} {{背景}}");
    assert.equal(sample.generation.negativePrompt, "");
  }

  const dup = mod.duplicateCreationRecipe(samples[0], { newId: () => "recipe-dup", now: () => 1234 });
  assert.equal(dup.recipeId, "recipe-dup");
  assert.equal(dup.isBuiltInSample, false);
  assert.equal(dup.category, "食品");
  assert.equal(dup.revision, 1);
  assert.match(dup.name, /副本/);

  // Legacy v1 recipe (without category, model, composition) validates cleanly with safe defaults
  const legacy = mod.validateCreationRecipe({
    recipeId: "legacy-1",
    name: "旧版配方",
    generation: { promptTemplate: "保持产品主体不变" },
    refinement: { enabled: true, mode: "grid", rows: 2, cols: 2, overlap: 64, compositionMode: "context", featherWidth: 16 }
  });
  assert.equal(legacy.category, "通用");
  assert.equal(legacy.composition.mode, "context");
  assert.equal(legacy.composition.featherWidth, 16);
});

test("recipeBatchService supports updateRecipe, duplicateRecipe (including builtin samples), and resolveRecipePrompt", async () => {
  const { createRecipeBatchService } = await import(serviceUrl);
  const recipes = new Map();
  const store = {
    async saveCreationRecipe(recipe) {
      const prev = recipes.get(recipe.recipeId);
      const saved = structuredClone({ ...recipe, revision: prev ? prev.revision + 1 : (recipe.revision || 1) });
      recipes.set(saved.recipeId, saved);
      return saved;
    },
    async getCreationRecipe(id) { return recipes.get(id) || null; },
    async listCreationRecipes() { return [...recipes.values()]; },
    async deleteCreationRecipe(id) { recipes.delete(id); return { deleted: true, recipeId: id }; },
    async createRecipeBatchRun(run, list) { return { batchRun: run, items: list }; },
    async getRecipeBatchRun() { return null; },
    async listRecipeBatchRuns() { return []; },
    async updateRecipeBatchRun() { return null; },
    async listRecipeBatchItems() { return []; },
    async updateRecipeBatchItem() { return null; }
  };

  let seq = 1;
  const service = createRecipeBatchService({
    recipeStore: store,
    newId: (prefix) => `${prefix}-${seq++}`,
    now: () => 5000
  });

  assert.equal(service.getBuiltinSampleRecipes().length, 4);

  const copied = await service.duplicateRecipe("sample-maternal", { name: "奶瓶主图模板" });
  assert.equal(copied.name, "奶瓶主图模板");
  assert.equal(copied.category, "母婴");
  assert.equal(copied.isBuiltInSample, false);

  const updated = await service.updateRecipe(copied.recipeId, {
    category: "包装",
    generation: { model: "flux-pro", negativePrompt: "blurry", width: 1024, height: 1024 }
  });
  assert.equal(updated.revision, 2);
  assert.equal(updated.category, "包装");
  assert.equal(updated.generation.model, "flux-pro");
  assert.equal(updated.generation.width, 1024);

  const preview = await service.resolveRecipePrompt(updated.recipeId, {
    "产品名": "PPSU奶瓶",
    "卖点": "防胀气",
    "背景": "浅木纹桌面"
  });
  assert.equal(preview, "PPSU奶瓶 防胀气 浅木纹桌面");
});

test("portableBackup round-trips enriched creationRecipes and stays compatible with legacy backups without creationRecipes", async () => {
  const [{ validateCreationRecipe }, backup] = await Promise.all([import(recipeUrl), import(backupUrl)]);
  const recipe = validateCreationRecipe({
    recipeId: "r-backup-1",
    name: "食品大促配方",
    category: "节日大促",
    generation: {
      model: "nano-banana",
      promptTemplate: "{{产品名}} {{卖点}} {{背景}}",
      negativePrompt: "text error",
      width: 800,
      height: 800,
      referenceStrength: 0.6
    },
    composition: { mode: "context", featherWidth: 24, blendOpacity: 0.95, preserveAlpha: true }
  });

  const emptyCoreSnapshot = {
    recordFiles: [
      { path: "core/records/projects.json", records: [] },
      { path: "core/records/assets.json", records: [] },
      { path: "core/records/runs.json", records: [] },
      { path: "core/records/libraryItems.json", records: [] },
      { path: "core/records/settings.json", records: [] }
    ],
    assets: [],
    omittedSettings: []
  };
  const baseSwitches = {
    workbench: true, batchPlanner: true, workflowRunner: true, assetLibrary: true,
    newExporter: true, refinementRunner: true, compositionEngine: true
  };
  const baseWorkbench = {
    batches: [], batchItems: [], commandJournal: [], workflowTemplates: [], workflowTemplateRevisions: [],
    workflowRuns: [], savedFavorites: [], savedFavoriteBlobs: [], collections: [], collectionFavorites: [],
    resultTags: [], favoriteUses: [], refinementJobs: [], refinementTiles: [], refinementAssets: [],
    compositionAttempts: [], creativeProjects: [], creativeVersions: [], creativeAssets: [],
    creativeAssetBlobs: [], flowDefinitions: [], creativeRuns: [], creativeOperations: [],
    reviewDecisions: [], deliverySets: [], creationRecipes: [recipe], recipeBatchRuns: [], recipeBatchItems: []
  };

  const pkg = await backup.buildPortableBackupPackage({
    coreSnapshot: emptyCoreSnapshot,
    workbenchRecords: baseWorkbench,
    workbenchAssets: [],
    featureSwitches: baseSwitches,
    digestBlob: async () => "0".repeat(64)
  });
  const recipesEntry = pkg.files.find((f) => f.path === "workbench/records/creationRecipes.json");
  const parsedRecipes = JSON.parse(await recipesEntry.blob.text());
  assert.equal(parsedRecipes.length, 1);
  assert.equal(parsedRecipes[0].category, "节日大促");
  assert.equal(parsedRecipes[0].generation.model, "nano-banana");

  const restoredRecipes = backup.markPortableRestoreRecords("creationRecipes", parsedRecipes);
  assert.equal(restoredRecipes.length, 1);
  assert.equal(restoredRecipes[0].composition.featherWidth, 24);

  // Legacy workbench records without creationRecipes/recipeBatchRuns/recipeBatchItems still package & validate cleanly
  const legacyWorkbench = { ...baseWorkbench };
  delete legacyWorkbench.creationRecipes;
  delete legacyWorkbench.recipeBatchRuns;
  delete legacyWorkbench.recipeBatchItems;
  const legacyPkg = await backup.buildPortableBackupPackage({
    coreSnapshot: emptyCoreSnapshot,
    workbenchRecords: legacyWorkbench,
    workbenchAssets: [],
    featureSwitches: baseSwitches,
    digestBlob: async () => "0".repeat(64)
  });
  assert.equal(legacyPkg.manifest.databases.workbench.stores.creationRecipes, 0);
});
