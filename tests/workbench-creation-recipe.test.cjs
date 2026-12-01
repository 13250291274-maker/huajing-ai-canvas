const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const recipeUrl = pathToFileURL(path.resolve(__dirname, "../renderer/canvas/workbench/domain/creationRecipe.mjs")).href;

test("creationRecipe validates serializability, rejects blobs/paths/tokens, and renders variables", async () => {
  const mod = await import(recipeUrl);
  const recipe = mod.validateCreationRecipe({
    recipeId: "recipe-1",
    name: "鞋子主图套娃",
    generation: {
      promptTemplate: "为{{商品名}}生成第{{序号}}张主图，原图={{原图名}}",
      outputsPerItem: 2,
      fixedFavoriteRefs: [{ favoriteId: "fav-1", sha256: "a".repeat(64) }]
    },
    refinement: { enabled: true, mode: "grid", rows: 2, cols: 2, overlap: 64 },
    exportPolicy: { mode: "directory", grouping: "by-product", includePrompts: true }
  });

  assert.equal(
    mod.renderRecipePrompt(recipe.generation.promptTemplate, { productName: "运动鞋", index: 1, sourceName: "shoe.png" }),
    "为运动鞋生成第1张主图，原图=shoe.png"
  );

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
  assert.equal(imported.generation.promptTemplate, recipe.generation.promptTemplate);
});
