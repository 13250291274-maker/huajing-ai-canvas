const DATABASE_NAME = "gpt-node-canvas";
const DATABASE_VERSION = 20;
const ASSET_PATH_PATTERN = /^core\/assets\/\d{8}\.blob$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const STARTER_PROJECT_ID_PATTERN = /^project-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SETTINGS_ALLOWLIST = new Set();
const STORE_DEFINITIONS = [
  { name: "projects", keyPath: "id" },
  { name: "assets", keyPath: "id" },
  { name: "runs", keyPath: "id" },
  { name: "libraryItems", keyPath: "id" },
  { name: "settings", keyPath: "key" }
];
const STORE_NAMES = STORE_DEFINITIONS.map(({ name }) => name);

function isPlainRecord(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function assertPlainRecord(value, label) {
  if (!isPlainRecord(value)) throw new TypeError(`${label}必须是普通对象。`);
  return value;
}

function assertJsonValue(value, label, ancestors = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`${label}只能包含有限数字。`);
    return;
  }
  if (!value || typeof value !== "object" || (typeof Blob !== "undefined" && value instanceof Blob)) {
    throw new TypeError(`${label}只能包含普通 JSON 数据。`);
  }
  if (Array.isArray(value)) {
    if (Object.getPrototypeOf(value) !== Array.prototype) throw new TypeError(`${label}只能包含普通 JSON 数据。`);
    if (ancestors.has(value)) throw new TypeError(`${label}不能包含循环引用。`);
    ancestors.add(value);
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.hasOwn(value, index)) throw new TypeError(`${label}不能包含稀疏数组。`);
      assertJsonValue(value[index], label, ancestors);
    }
    if (Reflect.ownKeys(value).some((key) => typeof key === "symbol" || (key !== "length" && !/^\d+$/.test(key)))) {
      throw new TypeError(`${label}只能包含普通 JSON 数据。`);
    }
    ancestors.delete(value);
    return;
  }
  if (!isPlainRecord(value)) throw new TypeError(`${label}只能包含普通 JSON 数据。`);
  if (ancestors.has(value)) throw new TypeError(`${label}不能包含循环引用。`);
  ancestors.add(value);
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") throw new TypeError(`${label}只能包含普通 JSON 数据。`);
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !("value" in descriptor)) throw new TypeError(`${label}只能包含普通 JSON 数据。`);
    assertJsonValue(descriptor.value, label, ancestors);
  }
  ancestors.delete(value);
}

function assertOnlyKeys(value, allowedKeys, label) {
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = typeof key === "string" ? Object.getOwnPropertyDescriptor(value, key) : null;
    if (typeof key !== "string" || !allowedKeys.has(key) || !descriptor?.enumerable || !("value" in descriptor)) {
      throw new TypeError(`${label}字段无效。`);
    }
  }
}

function assertStoredKey(value, label) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError(`${label}编号无效。`);
  return value;
}

function compareKeys(left, right) {
  const a = String(left);
  const b = String(right);
  return a < b ? -1 : a > b ? 1 : 0;
}

function sortByKey(records, keyPath) {
  return records.slice().sort((left, right) => compareKeys(left?.[keyPath], right?.[keyPath]));
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function sha256Blob(blob, digestBlob, context = {}) {
  if (!(typeof Blob !== "undefined" && blob instanceof Blob)) throw new TypeError("素材内容不是 Blob。");
  let digest;
  if (typeof digestBlob === "function") {
    digest = await digestBlob(blob, context);
  } else {
    if (!globalThis.crypto?.subtle) throw new Error("当前环境无法计算 SHA-256，请提供 SHA-256 校验器后重试。");
    const bytes = await blob.arrayBuffer();
    const result = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    digest = [...new Uint8Array(result)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  if (typeof digest !== "string" || !SHA256_PATTERN.test(digest)) throw new TypeError("SHA-256 校验结果格式无效。");
  return digest;
}

function openExistingDatabase(indexedDB) {
  if (!indexedDB || typeof indexedDB.open !== "function" || typeof indexedDB.databases !== "function") {
    throw new Error("当前环境无法确认核心数据库是否已存在；为避免创建空库，已停止。");
  }
  return Promise.resolve(indexedDB.databases()).then((databases) => {
    const info = databases?.find?.((entry) => entry?.name === DATABASE_NAME);
    if (!info) throw new Error("核心画布数据库不存在；没有创建新数据库。");
    if (info.version !== DATABASE_VERSION) throw new Error(`核心画布数据库版本不是 ${DATABASE_VERSION}，已停止。`);

    return new Promise((resolve, reject) => {
      let request;
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      try {
        request = indexedDB.open(DATABASE_NAME);
      } catch (error) {
        fail(error);
        return;
      }
      request.onupgradeneeded = (event) => {
        try {
          (event.target?.transaction || request.transaction)?.abort();
        } catch {
          // The open request is rejected below if a concurrent deletion caused an upgrade.
        }
        fail(new Error("核心画布数据库在检查期间发生变化，已阻止创建或升级数据库。"));
      };
      request.onerror = () => fail(request.error || new Error("无法打开核心画布数据库。"));
      request.onsuccess = () => {
        if (settled) {
          request.result?.close?.();
          return;
        }
        settled = true;
        const database = request.result;
        try {
          assertDatabaseSchema(database);
          resolve(database);
        } catch (error) {
          database?.close?.();
          reject(error);
        }
      };
    });
  });
}

function assertDatabaseSchema(database) {
  if (database?.name !== DATABASE_NAME || database?.version !== DATABASE_VERSION) {
    throw new Error(`核心画布数据库必须是已存在的 v${DATABASE_VERSION} 数据库。`);
  }
  const missing = STORE_NAMES.filter((name) => !database.objectStoreNames?.contains?.(name));
  if (missing.length) throw new Error(`核心画布数据库缺少数据表：${missing.join("、")}。`);
}

function readAllStores(database) {
  return new Promise((resolve, reject) => {
    let transaction;
    const records = Object.create(null);
    let requestError = null;
    try {
      transaction = database.transaction(STORE_NAMES, "readonly");
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(records);
    transaction.onerror = (event) => { requestError = event.target?.error || transaction.error || requestError; };
    transaction.onabort = () => reject(requestError || transaction.error || new Error("读取核心数据库失败。"));
    try {
      for (const { name } of STORE_DEFINITIONS) {
        const request = transaction.objectStore(name).getAll();
        request.onsuccess = () => { records[name] = request.result; };
        request.onerror = (event) => {
          requestError = event.target?.error || request.error;
          try { transaction.abort(); } catch { reject(requestError); }
        };
      }
    } catch (error) {
      requestError = error;
      try { transaction.abort(); } catch { reject(error); }
    }
  });
}

function readStoreCounts(database) {
  return new Promise((resolve, reject) => {
    let transaction;
    const counts = Object.create(null);
    let requestError = null;
    try {
      transaction = database.transaction(STORE_NAMES, "readonly");
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve(counts);
    transaction.onerror = (event) => { requestError = event.target?.error || transaction.error || requestError; };
    transaction.onabort = () => reject(requestError || transaction.error || new Error("检查核心数据库失败。"));
    try {
      for (const { name } of STORE_DEFINITIONS) {
        const request = transaction.objectStore(name).count();
        request.onsuccess = () => { counts[name] = request.result; };
        request.onerror = (event) => {
          requestError = event.target?.error || request.error;
          try { transaction.abort(); } catch { reject(requestError); }
        };
      }
    } catch (error) {
      requestError = error;
      try { transaction.abort(); } catch { reject(error); }
    }
  });
}

function assertStarterProject(record) {
  assertPlainRecord(record, "默认空白画布");
  assertOnlyKeys(record, new Set(["id", "name", "graph", "createdAt", "updatedAt"]), "默认空白画布");
  if (Object.keys(record).length !== 5 || typeof record.id !== "string" || !STARTER_PROJECT_ID_PATTERN.test(record.id)
    || record.name !== "我的第一个画布" || !Number.isSafeInteger(record.createdAt)
    || !Number.isSafeInteger(record.updatedAt) || record.updatedAt !== record.createdAt) {
    throw new TypeError("目标画布不是程序创建的默认空白画布。");
  }
  assertPlainRecord(record.graph, "默认空白画布图形");
  assertOnlyKeys(record.graph, new Set(["nodes", "edges"]), "默认空白画布图形");
  if (Object.keys(record.graph).length !== 2 || !Array.isArray(record.graph.nodes) || record.graph.nodes.length !== 0
    || !Array.isArray(record.graph.edges) || record.graph.edges.length !== 0) {
    throw new TypeError("目标画布不是默认空白画布；其中已存在画布内容。");
  }
  assertJsonValue(record, "默认空白画布");
  return record;
}

function effectiveProjectRecords(validated, preservedStarterProject) {
  const projects = validated.recordsByStore.projects.slice();
  if (!preservedStarterProject) return sortByKey(projects, "id");
  assertStarterProject(preservedStarterProject);
  const collision = projects.find((project) => project.id === preservedStarterProject.id);
  if (collision && canonicalJson(collision) !== canonicalJson(preservedStarterProject)) {
    throw new Error("备份画布编号与目标默认画布冲突且内容不同，已停止恢复。");
  }
  if (!collision) projects.push(preservedStarterProject);
  return sortByKey(projects, "id");
}

async function assertDatabaseEmpty(database) {
  const actual = await readAllStores(database);
  const occupied = STORE_NAMES.filter((name) => name !== "projects" && actual[name].length !== 0);
  if (occupied.length) throw new Error(`目标核心数据库必须为空；已有数据表：${occupied.join("、")}。`);
  if (actual.projects.length === 0) return null;
  if (actual.projects.length !== 1) throw new Error("目标核心数据库只能保留一张默认空白画布；已有其他画布资料。");
  return structuredClone(assertStarterProject(actual.projects[0]));
}

function validateSourceRecords(recordsByStore) {
  for (const { name, keyPath } of STORE_DEFINITIONS) {
    const records = recordsByStore[name];
    if (!Array.isArray(records)) throw new TypeError(`核心数据表 ${name} 读取结果无效。`);
    const seenKeys = new Set();
    for (const record of records) {
      assertPlainRecord(record, `${name}记录`);
      const key = assertStoredKey(record[keyPath], `${name}记录`);
      if (seenKeys.has(key)) throw new TypeError(`${name}记录编号重复。`);
      seenKeys.add(key);
      if (name === "assets") {
        const { blob, ...metadata } = record;
        if (!(typeof Blob !== "undefined" && blob instanceof Blob)) throw new TypeError(`素材 ${key} 缺少有效 Blob。`);
        assertJsonValue(metadata, `${name}记录`);
        if (Object.hasOwn(metadata, "blobRef")) throw new TypeError("原始素材记录包含保留字段 blobRef。");
      } else if (name === "settings") {
        if (SETTINGS_ALLOWLIST.has(key)) assertJsonValue(record, `${name}记录`);
      } else {
        assertJsonValue(record, `${name}记录`);
      }
    }
  }
}

function validateAssetReferences(recordsByStore, assetIds) {
  const requireAsset = (assetId, label) => {
    if (assetId === undefined || assetId === null || assetId === "") return;
    if (typeof assetId !== "string" || !assetIds.has(assetId)) throw new TypeError(`${label}引用的素材不存在。`);
  };
  for (const project of recordsByStore.projects) {
    const nodes = project.graph?.nodes;
    if (!Array.isArray(nodes)) continue;
    for (const node of nodes) {
      if (["image", "result", "file"].includes(node?.kind)) requireAsset(node.assetId, `画布 ${project.id}`);
    }
  }
  for (const item of recordsByStore.libraryItems) {
    if (Object.hasOwn(item, "assetId")) requireAsset(item.assetId, `素材库项目 ${item.id}`);
  }
}

async function readCorePortableRecords({ indexedDB = globalThis.indexedDB, digestBlob, onProgress } = {}) {
  const database = await openExistingDatabase(indexedDB);
  try {
    const source = await readAllStores(database);
    validateSourceRecords(source);

    const sortedAssets = sortByKey(source.assets, "id");
    const assetIds = new Set(sortedAssets.map(({ id }) => id));
    validateAssetReferences(source, assetIds);
    const assets = [];
    const assetsById = new Map();
    for (let index = 0; index < sortedAssets.length; index += 1) {
      const record = sortedAssets[index];
      const path = `core/assets/${String(index + 1).padStart(8, "0")}.blob`;
      const blob = record.blob;
      const sha256 = await sha256Blob(blob, digestBlob, { assetId: record.id, path, phase: "export" });
      const entry = { assetId: record.id, path, mimeType: blob.type || "", size: blob.size, sha256, blob };
      assets.push(entry);
      assetsById.set(record.id, entry);
      await onProgress?.({ phase: "export-assets", completedRecords: index + 1, totalRecords: sortedAssets.length, assetId: record.id });
    }

    const recordFiles = [];
    const omittedSettings = [];
    for (const { name, keyPath } of STORE_DEFINITIONS) {
      if (name === "assets") {
        const records = sortedAssets.map(({ blob, ...record }) => ({
          ...record,
          blobRef: assetsById.get(record.id).path
        }));
        recordFiles.push({ path: `core/records/${name}.json`, records });
        continue;
      }
      if (name === "settings") {
        const records = [];
        for (const setting of sortByKey(source.settings, keyPath)) {
          if (!SETTINGS_ALLOWLIST.has(setting.key)) {
            omittedSettings.push({
              key: setting.key,
              reason: setting.key === "material-library-directory"
                ? "目录句柄不能跨设备导出。"
                : "该设置不在可导出白名单中。"
            });
            continue;
          }
          records.push(setting);
        }
        recordFiles.push({ path: `core/records/${name}.json`, records });
        continue;
      }
      recordFiles.push({ path: `core/records/${name}.json`, records: sortByKey(source[name], keyPath) });
    }
    return { recordFiles, assets, omittedSettings };
  } finally {
    database.close();
  }
}

async function assertCorePortableTargetEmpty(options = {}) {
  const { indexedDB = globalThis.indexedDB, snapshot, expectedPreservedStarterProject } = options;
  const database = await openExistingDatabase(indexedDB);
  try {
    const preservedStarterProject = await assertDatabaseEmpty(database);
    if (snapshot) effectiveProjectRecords(validatePortableSnapshot(snapshot), preservedStarterProject);
    if (Object.hasOwn(options, "expectedPreservedStarterProject")
      && canonicalJson(preservedStarterProject) !== canonicalJson(expectedPreservedStarterProject ?? null)) {
      throw new Error("恢复前目标默认空白画布发生变化，已停止且没有创建转移记录。");
    }
    return { databaseName: DATABASE_NAME, version: DATABASE_VERSION, storeNames: STORE_NAMES.slice(), preservedStarterProject };
  } finally {
    database.close();
  }
}

function validatePortableSnapshot(snapshot) {
  assertPlainRecord(snapshot, "核心数据库备份");
  assertOnlyKeys(snapshot, new Set(["recordFiles", "assets", "omittedSettings"]), "核心数据库备份");
  if (!Array.isArray(snapshot.recordFiles) || snapshot.recordFiles.length !== STORE_DEFINITIONS.length) {
    throw new TypeError("核心数据库记录文件列表不完整。 ");
  }
  if (!Array.isArray(snapshot.assets) || !Array.isArray(snapshot.omittedSettings)) {
    throw new TypeError("核心数据库素材索引或省略设置列表无效。 ");
  }
  assertJsonValue(snapshot.recordFiles, "核心数据库记录文件列表");
  assertJsonValue(snapshot.omittedSettings, "省略设置列表");
  const recordFiles = new Map();
  for (const file of snapshot.recordFiles) {
    assertPlainRecord(file, "核心数据库记录文件");
    assertOnlyKeys(file, new Set(["path", "records"]), "核心数据库记录文件");
    if (typeof file.path !== "string" || !Array.isArray(file.records) || recordFiles.has(file.path)) {
      throw new TypeError("核心数据库记录文件重复或格式无效。 ");
    }
    recordFiles.set(file.path, file.records);
  }
  const recordsByStore = Object.create(null);
  for (const { name, keyPath } of STORE_DEFINITIONS) {
    const path = `core/records/${name}.json`;
    const records = recordFiles.get(path);
    if (!records) throw new TypeError(`核心数据库缺少记录文件：${path}。`);
    recordsByStore[name] = records;
    const seenKeys = new Set();
    for (const record of records) {
      assertPlainRecord(record, `${name}记录`);
      assertJsonValue(record, `${name}记录`);
      const key = assertStoredKey(record[keyPath], `${name}记录`);
      if (seenKeys.has(key)) throw new TypeError(`${name}记录编号重复。`);
      seenKeys.add(key);
    }
  }
  if (recordFiles.size !== STORE_DEFINITIONS.length) throw new TypeError("核心数据库包含未知记录文件。 ");

  const assetsById = new Map();
  const paths = new Set();
  const assets = snapshot.assets.map((entry) => {
    assertPlainRecord(entry, "素材索引");
    assertOnlyKeys(entry, new Set(["assetId", "path", "mimeType", "size", "sha256", "blob"]), "素材索引");
    const assetId = assertStoredKey(entry.assetId, "素材索引");
    if (typeof entry.path !== "string" || !ASSET_PATH_PATTERN.test(entry.path)
      || typeof entry.mimeType !== "string"
      || !Number.isSafeInteger(entry.size) || entry.size < 0
      || typeof entry.sha256 !== "string" || !SHA256_PATTERN.test(entry.sha256)) {
      throw new TypeError(`素材 ${assetId} 的索引无效。`);
    }
    if (assetsById.has(assetId) || paths.has(entry.path)) throw new TypeError("素材索引编号或路径重复。 ");
    paths.add(entry.path);
    if (Object.hasOwn(entry, "blob") && !(typeof Blob !== "undefined" && entry.blob instanceof Blob)) {
      throw new TypeError(`素材 ${assetId} 的 Blob 无效。`);
    }
    const normalized = { assetId, path: entry.path, mimeType: entry.mimeType, size: entry.size, sha256: entry.sha256 };
    assetsById.set(assetId, normalized);
    return normalized;
  });
  const orderedAssets = sortByKey(assets, "assetId");
  if (orderedAssets.some((entry, index) => entry !== assets[index]
    || entry.path !== `core/assets/${String(index + 1).padStart(8, "0")}.blob`)) {
    throw new TypeError("素材索引必须按编号排序且文件路径序号连续。 ");
  }

  const assetRecords = recordsByStore.assets;
  if (assetRecords.length !== assets.length) throw new TypeError("素材记录与素材文件数量不一致。 ");
  const recordAssetIds = new Set();
  for (let recordIndex = 0; recordIndex < assetRecords.length; recordIndex += 1) {
    const record = assetRecords[recordIndex];
    if (Object.hasOwn(record, "blob")) throw new TypeError("素材记录不能直接包含 Blob。");
    const assetId = assertStoredKey(record.id, "素材记录");
    const assetIndexEntry = assetsById.get(assetId);
    if (!assetIndexEntry || record.id !== orderedAssets[recordIndex]?.assetId
      || record.blobRef !== assetIndexEntry.path || recordAssetIds.has(assetId)) {
      throw new TypeError(`素材记录 ${assetId} 的文件引用无效。`);
    }
    recordAssetIds.add(assetId);
  }
  const omittedKeys = new Set();
  for (const omitted of snapshot.omittedSettings) {
    assertPlainRecord(omitted, "省略设置");
    assertOnlyKeys(omitted, new Set(["key", "reason"]), "省略设置");
    if (typeof omitted.key !== "string" || typeof omitted.reason !== "string" || omittedKeys.has(omitted.key)) {
      throw new TypeError("省略设置列表无效。 ");
    }
    omittedKeys.add(omitted.key);
  }
  for (const setting of recordsByStore.settings) {
    if (!SETTINGS_ALLOWLIST.has(setting.key)) throw new TypeError(`设置 ${setting.key} 不在可恢复白名单中。`);
  }
  validateAssetReferences(recordsByStore, new Set(assetsById.keys()));
  return { recordsByStore, assets, assetsById };
}

async function resolveSnapshotAsset(entry, { readAsset, digestBlob } = {}) {
  if (typeof readAsset !== "function") throw new TypeError("恢复素材时必须提供逐文件读取器。");
  const context = { assetId: entry.assetId, size: entry.size, mimeType: entry.mimeType, sha256: entry.sha256 };
  const blob = await readAsset(entry.path, context);
  if (!(typeof Blob !== "undefined" && blob instanceof Blob)) throw new Error(`备份素材文件缺失或格式错误：${entry.path}。`);
  if (blob.size !== entry.size || (blob.type || "") !== entry.mimeType) throw new Error(`备份素材大小或类型不匹配：${entry.path}。`);
  const digest = await sha256Blob(blob, digestBlob, { ...context, path: entry.path, phase: "restore" });
  if (digest !== entry.sha256) throw new Error(`备份素材 SHA-256 校验失败：${entry.path}。`);
  return blob;
}

function materializeExpectedRecords(validated, preservedStarterProject) {
  const expected = Object.create(null);
  for (const { name } of STORE_DEFINITIONS) {
    if (name === "projects") {
      expected.projects = effectiveProjectRecords(validated, preservedStarterProject);
      continue;
    }
    if (name !== "assets") {
      expected[name] = validated.recordsByStore[name];
      continue;
    }
    expected.assets = validated.recordsByStore.assets.map(({ blobRef, ...record }) => record);
  }
  return expected;
}

function getCompletedStorePrefix(validated, states, preservedStarterProject) {
  const completedStores = [];
  for (const { name } of STORE_DEFINITIONS) {
    const expectedCount = name === "projects"
      ? effectiveProjectRecords(validated, preservedStarterProject).length
      : validated.recordsByStore[name].length;
    if (expectedCount > 0 && states[name] !== "complete") break;
    completedStores.push(name);
  }
  return completedStores;
}

function buildRestoreCursor(validated, completedStores, preservedStarterProject) {
  const lastDefinition = completedStores.length ? STORE_DEFINITIONS[completedStores.length - 1] : null;
  const lastRecords = lastDefinition
    ? (lastDefinition.name === "projects"
      ? effectiveProjectRecords(validated, preservedStarterProject)
      : sortByKey(validated.recordsByStore[lastDefinition.name], lastDefinition.keyPath))
    : [];
  return {
    storePath: lastDefinition ? `core/records/${lastDefinition.name}.json` : null,
    lastKey: lastRecords.length ? lastRecords[lastRecords.length - 1][lastDefinition.keyPath] : null,
    assetIndex: completedStores.includes("assets") ? validated.assets.length : 0
  };
}

function buildAssetCursor(validated, assetIndex) {
  return {
    storePath: "core/records/assets.json",
    lastKey: assetIndex > 0 ? validated.assets[assetIndex - 1].assetId : null,
    assetIndex
  };
}

async function compareAssetPrefix(actualRecords, expectedRecords, assets, digestBlob) {
  if (actualRecords.length > expectedRecords.length) throw new Error("目标素材数据超过备份数量，已停止续传。");
  for (let index = 0; index < actualRecords.length; index += 1) {
    const actual = actualRecords[index];
    const expected = expectedRecords[index];
    const { blobRef, ...metadata } = expected;
    const { blob, ...actualMetadata } = actual || {};
    const asset = assets[index];
    if (!asset || actual.id !== asset.assetId || !blob || !(blob instanceof Blob)
      || canonicalJson(actualMetadata) !== canonicalJson(metadata)
      || blob.size !== asset.size || (blob.type || "") !== asset.mimeType) {
      throw new Error(`目标素材不是备份要求的连续前缀（${asset?.assetId || "未知素材"}），已停止续传。`);
    }
    const digest = await sha256Blob(blob, digestBlob, { assetId: asset.assetId, path: asset.path, phase: "resume-check" });
    if (digest !== asset.sha256) throw new Error(`目标素材 SHA-256 不匹配：${asset.path}。`);
  }
  return {
    assetIndex: actualRecords.length,
    complete: actualRecords.length === expectedRecords.length
  };
}

async function inspectStores(database, validated, { digestBlob, preservedStarterProject } = {}) {
  const actual = await readAllStores(database);
  const expectedByStore = materializeExpectedRecords(validated, preservedStarterProject);
  const states = Object.create(null);
  let assetIndex = 0;
  for (const { name, keyPath } of STORE_DEFINITIONS) {
    const expectedRecords = sortByKey(expectedByStore[name], keyPath);
    const actualRecords = sortByKey(actual[name], keyPath);
    if (name === "assets") {
      const prefix = await compareAssetPrefix(actualRecords, expectedRecords, validated.assets, digestBlob);
      assetIndex = prefix.assetIndex;
      states.assets = prefix.complete ? "complete" : assetIndex ? "prefix" : "empty";
      continue;
    }
    if (name === "projects" && preservedStarterProject && actualRecords.length === 1
      && canonicalJson(actualRecords[0]) === canonicalJson(preservedStarterProject)
      && expectedRecords.length > 1) {
      states.projects = "empty";
      continue;
    }
    if (actualRecords.length === 0) {
      states[name] = expectedRecords.length === 0 ? "complete" : "empty";
      continue;
    }
    if (actualRecords.length !== expectedRecords.length) {
      throw new Error(`目标数据表 ${name} 存在与备份不完整匹配的数据，已停止续传。`);
    }
    let matches = false;
    matches = canonicalJson(actualRecords) === canonicalJson(expectedRecords);
    if (!matches) throw new Error(`目标数据表 ${name} 与备份不匹配，已停止续传。`);
    states[name] = "complete";
  }
  const completedStores = getCompletedStorePrefix(validated, states, preservedStarterProject);
  const firstPending = completedStores.length;
  if (STORE_DEFINITIONS.slice(firstPending + 1).some(({ name }) => expectedByStore[name].length > 0 && states[name] === "complete")) {
    throw new Error("目标数据库存在跳过前序数据表的恢复数据，已停止续传。 ");
  }
  const cursor = states.assets === "prefix" ? buildAssetCursor(validated, assetIndex) : buildRestoreCursor(validated, completedStores, preservedStarterProject);
  const hasData = STORE_NAMES.some((name) => name === "projects" && preservedStarterProject
    && actual.projects.length === 1 && canonicalJson(actual.projects[0]) === canonicalJson(preservedStarterProject)
    ? false
    : actual[name].length > 0);
  return {
    states,
    completedStores,
    nextStore: STORE_DEFINITIONS[firstPending]?.name || null,
    cursor,
    assetIndex,
    complete: firstPending === STORE_DEFINITIONS.length,
    hasData
  };
}

function validateResumeCursor(cursor, progress, validated, preservedStarterProject) {
  if (cursor === undefined || cursor === null) {
    if (progress.hasData) throw new Error("目标数据库已有恢复数据；需要提供恢复游标后才能续传。 ");
    return;
  }
  assertPlainRecord(cursor, "恢复游标");
  assertOnlyKeys(cursor, new Set(["storePath", "lastKey", "assetIndex"]), "恢复游标");
  if (!Number.isSafeInteger(cursor.assetIndex) || cursor.assetIndex < 0) throw new TypeError("恢复游标素材序号无效。 ");
  let cursorIndex = -1;
  const assetStoreIndex = STORE_DEFINITIONS.findIndex(({ name }) => name === "assets");
  if (cursor.storePath !== null) {
    if (typeof cursor.storePath !== "string") throw new TypeError("恢复游标路径无效。 ");
    cursorIndex = STORE_DEFINITIONS.findIndex(({ name }) => `core/records/${name}.json` === cursor.storePath);
    if (cursorIndex < 0) throw new TypeError("恢复游标路径无效。 ");
    const { name, keyPath } = STORE_DEFINITIONS[cursorIndex];
    const expected = name === "assets" ? validated.assets : name === "projects"
      ? effectiveProjectRecords(validated, preservedStarterProject)
      : sortByKey(validated.recordsByStore[name], keyPath);
    if (name === "assets" && cursor.assetIndex > expected.length) throw new TypeError("恢复游标素材数量超过备份。 ");
    const expectedKey = name === "assets"
      ? (cursor.assetIndex ? expected[cursor.assetIndex - 1].assetId : null)
      : (expected.length ? expected[expected.length - 1][keyPath] : null);
    if (cursor.lastKey !== expectedKey) throw new TypeError("恢复游标记录编号与备份不匹配。 ");
  } else if (cursor.lastKey !== null) {
    throw new TypeError("恢复游标记录编号无效。 ");
  }
  if (cursorIndex < 0 && progress.hasData) throw new Error("恢复游标没有已提交数据，但目标数据库已有数据。 ");
  const expectedAssetIndex = cursorIndex > assetStoreIndex ? validated.assets.length : cursorIndex === assetStoreIndex ? cursor.assetIndex : 0;
  if (cursor.assetIndex !== expectedAssetIndex) throw new TypeError("恢复游标素材序号与备份不匹配。 ");
  const currentIndex = progress.cursor.storePath === null
    ? -1
    : STORE_DEFINITIONS.findIndex(({ name }) => `core/records/${name}.json` === progress.cursor.storePath);
  if (cursorIndex > currentIndex
    || (cursorIndex === assetStoreIndex && progress.cursor.storePath === cursor.storePath && cursor.assetIndex > progress.assetIndex)) {
    throw new Error("恢复游标超前于目标数据库已验证的数据，已停止。 ");
  }
}

function writeStore(database, name, records, writePermit) {
  if (!records.length) return Promise.resolve();
  const schedule = () => new Promise((resolve, reject) => {
    let transaction;
    let transactionError = null;
    try {
      transaction = database.transaction(name, "readwrite");
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = (event) => { transactionError = event.target?.error || transaction.error || transactionError; };
    transaction.onabort = () => reject(transactionError || transaction.error || new Error(`写入核心数据表 ${name} 失败。`));
    try {
      const store = transaction.objectStore(name);
      for (const record of records) {
        const request = store.add(record);
        request.onerror = (event) => {
          transactionError = event.target?.error || request.error;
          try { transaction.abort(); } catch { reject(transactionError); }
        };
      }
    } catch (error) {
      transactionError = error;
      try { transaction.abort(); } catch { reject(error); }
    }
  });
  return typeof writePermit === "function" ? writePermit(schedule) : schedule();
}

function clearStores(database, writePermit, preservedStarterProject) {
  const schedule = () => new Promise((resolve, reject) => {
    let transaction;
    let transactionError = null;
    try {
      transaction = database.transaction(STORE_NAMES, "readwrite");
    } catch (error) {
      reject(error);
      return;
    }
    transaction.oncomplete = () => resolve();
    transaction.onerror = (event) => { transactionError = event.target?.error || transaction.error || transactionError; };
    transaction.onabort = () => reject(transactionError || transaction.error || new Error("清理核心数据库失败。"));
    try {
      for (const name of STORE_NAMES) {
        const request = transaction.objectStore(name).clear();
        request.onerror = (event) => {
          transactionError = event.target?.error || request.error;
          try { transaction.abort(); } catch { reject(transactionError); }
        };
      }
      if (preservedStarterProject) transaction.objectStore("projects").add(preservedStarterProject);
    } catch (error) {
      transactionError = error;
      try { transaction.abort(); } catch { reject(error); }
    }
  });
  return typeof writePermit === "function" ? writePermit(schedule) : schedule();
}

async function restoreOneAsset(database, asset, record, { readAsset, digestBlob, writePermit }) {
  const blob = await resolveSnapshotAsset(asset, { readAsset, digestBlob });
  await writeStore(database, "assets", [{ ...record, blob }], writePermit);
}

async function inspectCorePortableRestoreProgress(snapshot, {
  indexedDB = globalThis.indexedDB,
  digestBlob,
  preservedStarterProject
} = {}) {
  const validated = validatePortableSnapshot(snapshot);
  const database = await openExistingDatabase(indexedDB);
  try {
    const progress = await inspectStores(database, validated, { digestBlob, preservedStarterProject });
    return {
      databaseName: DATABASE_NAME,
      version: DATABASE_VERSION,
      completedStores: progress.completedStores,
      nextStorePath: progress.nextStore ? `core/records/${progress.nextStore}.json` : null,
      cursor: progress.cursor,
      assetIndex: progress.assetIndex,
      assetLastKey: progress.assetIndex ? validated.assets[progress.assetIndex - 1].assetId : null,
      complete: progress.complete
    };
  } finally {
    database.close();
  }
}

async function restoreCorePortableRecords(snapshot, {
  indexedDB = globalThis.indexedDB,
  readAsset,
  digestBlob,
  onProgress,
  resumeCursor,
  writePermit,
  preservedStarterProject
} = {}) {
  const validated = validatePortableSnapshot(snapshot);
  const expected = materializeExpectedRecords(validated, preservedStarterProject);
  const database = await openExistingDatabase(indexedDB);
  try {
    let targetStarter = preservedStarterProject;
    if (resumeCursor === undefined || resumeCursor === null) {
      const foundStarter = await assertDatabaseEmpty(database);
      if (preservedStarterProject !== undefined && canonicalJson(foundStarter) !== canonicalJson(preservedStarterProject ?? null)) {
        throw new Error("恢复前目标默认空白画布发生变化，已停止续传。");
      }
      targetStarter = foundStarter;
    }
    const resolvedExpected = materializeExpectedRecords(validated, targetStarter);
    for (const { name } of STORE_DEFINITIONS) expected[name] = resolvedExpected[name];
    const progress = await inspectStores(database, validated, { digestBlob, preservedStarterProject: targetStarter });
    validateResumeCursor(resumeCursor, progress, validated, targetStarter);
    if (progress.complete) {
      return { restoredCounts: Object.fromEntries(STORE_DEFINITIONS.map(({ name }) => [name, expected[name].length])), cursor: progress.cursor };
    }
    for (const { name, keyPath } of STORE_DEFINITIONS) {
      const records = sortByKey(expected[name], keyPath);
      if (name === "assets") {
        if (validated.assets.length === 0) {
          await onProgress?.({
            storePath: "core/records/assets.json",
            completedRecords: 0,
            totalRecords: 0,
            completed: true,
            cursor: buildAssetCursor(validated, 0)
          });
          continue;
        }
        for (let index = progress.assetIndex; index < validated.assets.length; index += 1) {
          const asset = validated.assets[index];
          await restoreOneAsset(database, asset, records[index], { readAsset, digestBlob, writePermit });
          progress.assetIndex = index + 1;
          progress.states.assets = progress.assetIndex === validated.assets.length ? "complete" : "prefix";
          progress.completedStores = getCompletedStorePrefix(validated, progress.states, targetStarter);
          const cursor = buildAssetCursor(validated, progress.assetIndex);
          progress.cursor = cursor;
          await onProgress?.({
            storePath: cursor.storePath,
            assetId: asset.assetId,
            completedRecords: progress.assetIndex,
            totalRecords: validated.assets.length,
            completed: progress.assetIndex === validated.assets.length,
            cursor
          });
        }
        continue;
      }
      if (progress.states[name] === "complete") {
        if (records.length === 0) {
          progress.completedStores = getCompletedStorePrefix(validated, progress.states, targetStarter);
          const cursor = buildRestoreCursor(validated, progress.completedStores, targetStarter);
          await onProgress?.({
            storePath: `core/records/${name}.json`,
            completedRecords: 0,
            totalRecords: 0,
            completed: true,
            cursor
          });
        }
        continue;
      }
      const recordsToWrite = name === "projects" && targetStarter
        ? records.filter((record) => record.id !== targetStarter.id)
        : records;
      await writeStore(database, name, recordsToWrite, writePermit);
      progress.states[name] = "complete";
      progress.completedStores = getCompletedStorePrefix(validated, progress.states, targetStarter);
      const cursor = buildRestoreCursor(validated, progress.completedStores, targetStarter);
      await onProgress?.({
        storePath: cursor.storePath,
        completedRecords: records.length,
        totalRecords: records.length,
        completed: true,
        cursor
      });
    }
    const finalProgress = await inspectStores(database, validated, { digestBlob, preservedStarterProject: targetStarter });
    if (!finalProgress.complete) throw new Error("核心数据库恢复尚未完整完成。 ");
    return { restoredCounts: Object.fromEntries(STORE_DEFINITIONS.map(({ name }) => [name, expected[name].length])), cursor: finalProgress.cursor };
  } finally {
    database.close();
  }
}

async function clearCorePortableTarget({
  indexedDB = globalThis.indexedDB,
  snapshot,
  resumeCursor,
  digestBlob,
  onProgress,
  writePermit,
  preservedStarterProject
} = {}) {
  const validated = validatePortableSnapshot(snapshot);
  const database = await openExistingDatabase(indexedDB);
  try {
    const progress = await inspectStores(database, validated, { digestBlob, preservedStarterProject });
    if (!progress.hasData) return { cleared: false, alreadyEmpty: true, clearedStores: [] };
    validateResumeCursor(resumeCursor, progress, validated, preservedStarterProject);
    await clearStores(database, writePermit, preservedStarterProject);
    const actual = await readAllStores(database);
    if (STORE_NAMES.some((name) => name !== "projects" && actual[name].length !== 0)
      || (preservedStarterProject
        ? actual.projects.length !== 1 || canonicalJson(actual.projects[0]) !== canonicalJson(preservedStarterProject)
        : actual.projects.length !== 0)) {
      throw new Error("核心数据库清理后仍有非默认资料，已停止。 ");
    }
    await onProgress?.({ phase: "clear", completed: true, clearedStores: progress.completedStores, cursor: progress.cursor });
    return { cleared: true, alreadyEmpty: false, clearedStores: progress.completedStores };
  } finally {
    database.close();
  }
}

export {
  assertCorePortableTargetEmpty,
  clearCorePortableTarget,
  inspectCorePortableRestoreProgress,
  readCorePortableRecords,
  restoreCorePortableRecords
};
