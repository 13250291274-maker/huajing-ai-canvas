const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const test = require("node:test");

const modulePath = path.resolve(__dirname, "../renderer/canvas/workbench/services/refinementProjectService.mjs");

test("creates only the persisted refinement job and verifies the exact Core project receipt", async () => {
  const { createRefinementProjectService } = await import(pathToFileURL(modulePath));
  const messages = [];
  const service = createRefinementProjectService({
    async sendMessage(message) {
      messages.push(message);
      return { accepted: true, projectId: "project-one", taskIds: ["task-a", "task-b"], replayed: true };
    }
  });
  const result = await service.createProject({ jobId: "job-one", projectId: "project-one" }, [{ taskId: "task-a" }, { taskId: "task-b" }]);

  assert.deepEqual(messages, [{ type: "WORKBENCH_CREATE_REFINEMENT_PROJECT", jobId: "job-one" }]);
  assert.deepEqual(result, { accepted: true, projectId: "project-one", taskIds: ["task-a", "task-b"], replayed: true });
});

test("treats unknown or mismatched Core project receipts as unconfirmed", async () => {
  const { createRefinementProjectService } = await import(pathToFileURL(modulePath));
  const service = createRefinementProjectService({ async sendMessage() { return { accepted: true, projectId: "other-project", taskIds: ["task-a"] }; } });
  await assert.rejects(
    service.createProject({ jobId: "job-one", projectId: "project-one" }, [{ taskId: "task-a" }]),
    /未确认/
  );
});

test("rejects malformed jobs and tile counts before sending", async () => {
  const { createRefinementProjectService } = await import(pathToFileURL(modulePath));
  let sends = 0;
  const service = createRefinementProjectService({ async sendMessage() { sends += 1; return null; } });
  await assert.rejects(service.createProject(null, []), /无效/);
  await assert.rejects(service.createProject({ jobId: "job-one", projectId: "project-one" }, []), /无效/);
  assert.equal(sends, 0);
});
