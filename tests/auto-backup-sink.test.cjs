const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { assertSafeColdBackupDirectory, createAutoBackupSink } = require("../src/platform/autoBackupSink.js");

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function withTemp(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "huajing-auto-backup-test-"));
  try {
    await fn(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

test("assertSafeColdBackupDirectory rejects UNC paths and directories overlapping install/data roots", async () => {
  await withTemp(async (root) => {
    const installDir = path.join(root, "app");
    const dataDir = path.join(installDir, "data");
    const externalDir = path.join(root, "cold-backups");
    await fs.mkdir(dataDir, { recursive: true });
    await fs.mkdir(externalDir, { recursive: true });

    await assert.rejects(() => assertSafeColdBackupDirectory("\\\\server\\share\\bak", { forbiddenRoots: [installDir] }), /UNC|网络/);
    await assert.rejects(() => assertSafeColdBackupDirectory(dataDir, { forbiddenRoots: [installDir, dataDir] }), /重叠/);
    await assert.rejects(() => assertSafeColdBackupDirectory(installDir, { forbiddenRoots: [dataDir] }), /重叠/);
    const safe = await assertSafeColdBackupDirectory(externalDir, { forbiddenRoots: [installDir, dataDir] });
    assert.equal(safe, await fs.realpath(externalDir));
  });
});

test("autoBackupSink deduplicates objects, keeps last N snapshots, GC orphans, and preserves old snapshots on cancel", async () => {
  await withTemp(async (root) => {
    const targetDir = path.join(root, "external");
    await fs.mkdir(targetDir, { recursive: true });
    let tick = 1000;
    const sender = {};
    const sink = createAutoBackupSink({
      dialog: { async showOpenDialog() { return { canceled: false, filePaths: [targetDir] }; } },
      now: () => { tick += 1000; return tick; }
    });

    const blobA = Buffer.from("blob-A-content");
    const blobB = Buffer.from("blob-B-content");
    const blobC = Buffer.from("blob-C-content");
    const shaA = sha256(blobA);
    const shaB = sha256(blobB);
    const shaC = sha256(blobC);

    // Snapshot 1: A + B
    const b1 = await sink.begin(sender, { targetDir, snapshotId: "snap-1", keepN: 2 });
    await sink.writeObjectChunk(sender, { jobId: b1.jobId, sha256: shaA, offset: 0, totalBytes: blobA.length, bytes: blobA });
    await sink.finishObject(sender, { jobId: b1.jobId, sha256: shaA });
    await sink.writeObjectChunk(sender, { jobId: b1.jobId, sha256: shaB, offset: 0, totalBytes: blobB.length, bytes: blobB });
    await sink.finishObject(sender, { jobId: b1.jobId, sha256: shaB });
    await sink.finish(sender, {
      jobId: b1.jobId,
      manifest: { createdAt: "2026-12-01T01:00:00.000Z", objectRefs: [{ sha256: shaA, size: blobA.length }, { sha256: shaB, size: blobB.length }] }
    });

    // Incremental check for Snapshot 2 (B + C): B must be deduplicated
    const check = await sink.checkObjects(sender, {
      targetDir,
      digests: [{ sha256: shaB, size: blobB.length }, { sha256: shaC, size: blobC.length }]
    });
    assert.deepEqual(check.missingSha256, [shaC]);

    const b2 = await sink.begin(sender, { targetDir, snapshotId: "snap-2", keepN: 2 });
    await sink.writeObjectChunk(sender, { jobId: b2.jobId, sha256: shaC, offset: 0, totalBytes: blobC.length, bytes: blobC });
    await sink.finishObject(sender, { jobId: b2.jobId, sha256: shaC });
    await sink.finish(sender, {
      jobId: b2.jobId,
      manifest: { createdAt: "2026-12-01T02:00:00.000Z", objectRefs: [{ sha256: shaB, size: blobB.length }, { sha256: shaC, size: blobC.length }] }
    });

    // Snapshot 3 (C only, keepN=2): evicts snap-1, keeps snap-2 & snap-3, GCs orphan A (B is still in snap-2)
    const b3 = await sink.begin(sender, { targetDir, snapshotId: "snap-3", keepN: 2 });
    const f3 = await sink.finish(sender, {
      jobId: b3.jobId,
      manifest: { createdAt: "2026-12-01T03:00:00.000Z", objectRefs: [{ sha256: shaC, size: blobC.length }] }
    });
    assert.equal(f3.keptCount, 2);
    assert.equal(f3.evictedCount, 1);
    assert.equal(f3.gcDeletedObjects, 1);

    // Cancelled snapshot 4 must not affect snap-2 or snap-3
    const b4 = await sink.begin(sender, { targetDir, snapshotId: "snap-4", keepN: 2 });
    await sink.cancel(sender, { jobId: b4.jobId });
    const listed = await sink.listSnapshots(sender, { targetDir });
    assert.deepEqual(listed.snapshots.map((s) => s.snapshotId), ["snap-3", "snap-2"]);
  });
});
