const assert = require("node:assert/strict");
const test = require("node:test");
const {
  proofCode, parsePicks, pageLayout, buildProofPdf, PAGE_WIDTH, PAGE_HEIGHT, MAX_PROOF_BYTES
} = require("../renderer/canvas/workbench/domain/proofBook.mjs");
const { renderProofPages } = require("../renderer/canvas/workbench/services/proofBook.mjs");
const { createStudioController } = require("../renderer/canvas/workbench/services/studioController.mjs");

test("proof numbers bind to ordered identities independently of names and prompts", async () => {
  const a = { origin: "favorite", id: "f", assetId: "a" };
  const b = { origin: "project-result", resultId: "r", assetId: "b" };
  const code = await proofCode("p", [a, b]);
  assert.match(code, /^[A-F0-9]{10}$/);
  assert.equal(await proofCode("p", [{ ...a, name: "renamed" }, { ...b, prompt: "private" }]), code);
  assert.notEqual(await proofCode("p", [b, a]), code);
  assert.notEqual(await proofCode("p", [a, { ...b, assetId: "replacement" }]), code);
  assert.notEqual(await proofCode("other", [a, b]), code);
});

test("client reply handles full-width, tagged, line-separated, overlapping ranges in first-occurrence order", () => {
  assert.deepEqual(parsePicks("＃００８、 3， １ - ３； 7至9\n#005–#006;1", 12), [8, 3, 1, 2, 7, 9, 5, 6]);
  assert.equal(parsePicks("1～120", 120).length, 120);
});

test("invalid or ambiguous replies reject the whole list", () => {
  for (const text of ["", "; ,", "10-1", "0", "2,13", "3.5", "1, 2-b", "01-02-03", "#", "1,2-0", "9".repeat(2001)]) {
    assert.throws(() => parsePicks(text, 12), undefined, text);
  }
  assert.throws(() => parsePicks("1", 121));
});

test("each proof cell leaves space for labels and stays within the A4 frame, including sparse final pages", () => {
  for (const limit of [6, 12]) {
    for (let count = 1; count <= limit; count++) {
      const cells = pageLayout(limit, count);
      assert.equal(cells.length, count);
      for (const [i, a] of cells.entries()) {
        assert.ok(a.x >= 80 && a.x + a.width <= PAGE_WIDTH - 80);
        assert.ok(a.y >= 230 && a.y + a.height + 45 <= PAGE_HEIGHT - 130);
        for (const b of cells.slice(i + 1)) {
          assert.ok(a.x + a.width < b.x || a.y + a.height + 45 < b.y);
        }
      }
    }
  }
  assert.ok(pageLayout(12, 1)[0].width > pageLayout(12)[0].width * 2);
  assert.throws(() => pageLayout(8));
  assert.throws(() => pageLayout(6, 7));
});

test("proof PDF cross-reference entries point to byte offsets even with binary image data", async () => {
  const jpeg = Uint8Array.of(255, 216, 254, 0, 10, 255, 217);
  const pdf = buildProofPdf([jpeg, jpeg]);
  assert.equal(pdf.type, "application/pdf");
  const text = Buffer.from(await pdf.arrayBuffer()).toString("latin1");
  const offset = Number(text.match(/startxref\n(\d+)/)[1]);
  const lines = text.slice(offset).split("\n");
  assert.deepEqual(lines.slice(0, 2), ["xref", "0 9"]);
  for (let id = 1; id <= 8; id++) {
    const start = Number(lines[id + 2].slice(0, 10));
    assert.ok(text.startsWith(id + " 0 obj\n", start));
  }
  assert.equal(text.match(/\/Type \/Page /g).length, 2);
  assert.equal(text.match(/\/Length 7 >>/g).length, 2);
});

test("invalid, oversized and empty proof jobs fail before writing files", async () => {
  assert.throws(() => buildProofPdf([]));
  assert.throws(() => buildProofPdf([Uint8Array.of(1)]));
  const huge = new Uint8Array(MAX_PROOF_BYTES);
  huge.set([255, 216]);
  huge.set([255, 217], huge.length - 2);
  assert.throws(() => buildProofPdf([huge]), /32 MiB/);
  await assert.rejects(renderProofPages({ items: Array(121) }), /120/);
});

test("proof download requires the correct project and filename code, and distinguishes cancellation", async () => {
  const calls = [];
  const controller = createStudioController({
    workflowCoordinator: { templateService: {}, workflowRunService: {} },
    collectionService: { listProjectResults: async () => [], listFavorites: async () => [] },
    exportCoordinator: {}, storage: {}, setStudioData: () => {},
    download: async options => { calls.push(options); return calls.length > 1 ? 1 : undefined; }
  });
  await controller.refresh({ view: "gallery", currentProjectId: "p" });
  const bytes = new Uint8Array(await buildProofPdf([Uint8Array.of(255, 216, 255, 217)]).arrayBuffer());
  const save = patch => controller.handleAction("save-gallery-proof", { projectId: "p", code: "123456ABCD", bytes, ...patch });
  for (const patch of [{ projectId: "other" }, { code: "../test" }, { bytes: new Uint8Array() }]) {
    assert.equal((await save(patch)).status, "failed");
  }
  assert.equal(calls.length, 0);
  assert.equal((await save()).status, "cancelled");
  assert.equal((await save()).status, "saved");
  assert.deepEqual(calls[0], { filename: "选片册-123456ABCD.pdf", saveAs: true, bytes });
});
