const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { createTempCacheCleaner } = require("../src/platform/tempCacheCleaner.js");

test("tempCacheCleaner deletes only aged temp files and skips agent-test endpoint dir and active files", async () => {
  const tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "huajing-temp-cleaner-"));
  try {
    const agentDir = path.join(tempRoot, "huajing-ai-canvas-agent-test");
    await fs.mkdir(agentDir, { recursive: true });
    const endpointFile = path.join(agentDir, "endpoint.json");
    await fs.writeFile(endpointFile, "{}", "utf8");

    const oldFile = path.join(tempRoot, "stale.tmp");
    const freshFile = path.join(tempRoot, "fresh.tmp");
    await fs.writeFile(oldFile, "old-bytes", "utf8");
    await fs.writeFile(freshFile, "fresh-bytes", "utf8");

    const nowMs = Date.now();
    const oldTime = new Date(nowMs - 2 * 60 * 60 * 1000);
    await fs.utimes(oldFile, oldTime, oldTime);
    await fs.utimes(endpointFile, oldTime, oldTime);

    const cleaner = createTempCacheCleaner({
      getTempRoot: () => tempRoot,
      now: () => nowMs
    });

    const scan = await cleaner.scanTemp();
    assert.deepEqual(scan.entries.map((e) => e.path), ["stale.tmp"]);

    const cleaned = await cleaner.cleanTemp({ paths: scan.entries.map((e) => e.path) });
    assert.equal(cleaned.deletedCount, 1);
    assert.equal(cleaned.freedBytes, 9);

    assert.equal(await fs.readFile(endpointFile, "utf8"), "{}");
    assert.equal(await fs.readFile(freshFile, "utf8"), "fresh-bytes");
    await assert.rejects(() => fs.stat(oldFile));
  } finally {
    await fs.rm(tempRoot, { recursive: true, force: true });
  }
});
