import { v01CoreMigration } from "./v01Core.mjs";
import { v05RefinementMigration } from "./v05Refinement.mjs";
import { v06CreativeAndIndexMigration } from "./v06CreativeAndIndex.mjs";
import { v07RecipesMigration } from "./v07Recipes.mjs";
import { v08TextLayersMigration } from "./v08TextLayers.mjs";

export { ensureObjectStore, refinementJobTimestamp } from "./helpers.mjs";

export const WORKBENCH_MIGRATIONS = Object.freeze([
  v01CoreMigration,
  v05RefinementMigration,
  v06CreativeAndIndexMigration,
  v07RecipesMigration,
  v08TextLayersMigration
]);

export function runWorkbenchMigrations(database, event) {
  // 所有迁移步骤均为幂等建表（ensureObjectStore），按版本顺序全量执行可兼容任意历史版本升级或补齐缺失表。
  for (const migration of WORKBENCH_MIGRATIONS) {
    migration.up(database, event);
  }
}
