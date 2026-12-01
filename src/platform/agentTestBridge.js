'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const { validateAgentTestRequest } = require('./agentTestPolicy.js');

const HOST = '127.0.0.1';
const ENDPOINT_PATH = '/v1/command';
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_AUTHORIZATION_LENGTH = 256;
const AGENT_TEST_CONTEXT_ERROR_CODES = new Set([
  'agent_test_inspect_tab_ready_timeout',
  'agent_test_context_project_load_failed',
  'agent_test_context_task_lookup_failed',
  'agent_test_context_site_resolution_failed',
  'agent_test_context_conversation_url_resolution_failed',
  'agent_test_context_platform_validation_failed',
  'agent_test_context_requested_site_validation_failed',
  'agent_test_context_input_collection_failed',
  'agent_test_context_prompt_composition_failed',
  'agent_test_context_reference_mode_read_failed',
  'agent_test_context_global_references_read_failed',
  'agent_test_context_reference_hash_failed',
  'agent_test_context_task_state_lookup_failed',
  'agent_test_context_eligibility_check_failed',
  'agent_test_context_prompt_hash_failed',
  'agent_test_context_summary_site_label_failed',
  'agent_test_context_summary_task_name_failed',
  'agent_test_context_summary_prompt_preview_failed',
  'agent_test_context_summary_reference_count_failed',
  'agent_test_context_summary_task_status_failed',
  'agent_test_context_summary_aspect_ratio_failed',
  'agent_test_context_summary_object_build_failed',
  'agent_test_context_binding_object_build_failed',
  'agent_test_context_result_reference_count_failed',
  'agent_test_context_result_assembly_failed_type_error',
  'agent_test_context_result_assembly_failed_reference_error',
  'agent_test_context_result_assembly_failed_range_error',
  'agent_test_context_result_assembly_failed_syntax_error',
  'agent_test_context_result_assembly_failed_other_error'
]);

function sendJson(response, statusCode, value) {
  const body = JSON.stringify(value);
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  response.end(body);
}

function matchesBearerToken(header, token, tokenDigest) {
  const match = typeof header === 'string' && header.length <= MAX_AUTHORIZATION_LENGTH
    ? /^Bearer ([A-Za-z0-9_-]+)$/.exec(header)
    : null;
  const suppliedToken = match ? match[1] : '';
  const suppliedDigest = createHash('sha256').update(suppliedToken).digest();
  return timingSafeEqual(suppliedDigest, tokenDigest);
}

function readRequestBody(request) {
  const contentLength = request.headers['content-length'];
  if (contentLength !== undefined) {
    if (!/^\d+$/.test(contentLength)) {
      request.resume();
      return Promise.reject({ statusCode: 400, message: 'Invalid request body.' });
    }
    if (Number(contentLength) > MAX_REQUEST_BYTES) {
      request.resume();
      return Promise.reject({ statusCode: 413, message: 'Request body is too large.' });
    }
  }

  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    request.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_REQUEST_BYTES) {
        settled = true;
        chunks.length = 0;
        request.resume();
        reject({ statusCode: 413, message: 'Request body is too large.' });
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (!settled) resolve(Buffer.concat(chunks).toString('utf8'));
    });
    request.on('error', () => {
      if (!settled) reject({ statusCode: 400, message: 'Invalid request body.' });
    });
  });
}

function createAgentTestBridge({ handlers, endpointPath = ENDPOINT_PATH, tokenBytes = 32, tokenFilePath } = {}) {
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) {
    throw new TypeError('Agent test handlers must be an object.');
  }
  if (Object.values(handlers).some((handler) => typeof handler !== 'function')) {
    throw new TypeError('Agent test handlers must be functions.');
  }
  if (endpointPath !== ENDPOINT_PATH) throw new TypeError('Agent test endpoint path is fixed.');
  if (!Number.isInteger(tokenBytes) || tokenBytes < 16 || tokenBytes > 128) {
    throw new TypeError('Agent test token size is invalid.');
  }
  if (typeof tokenFilePath !== 'string' || !path.isAbsolute(tokenFilePath)) {
    throw new TypeError('Agent test token file path must be absolute.');
  }

  const token = randomBytes(tokenBytes).toString('base64url');
  const tokenDigest = createHash('sha256').update(token).digest();
  let endpointFileWritten = false;
  let startPromise;
  let closePromise;

  const server = http.createServer(async (request, response) => {
    const currentAddress = server.address();
    const port = currentAddress && typeof currentAddress === 'object' ? currentAddress.port : 0;
    const remoteAddress = request.socket.remoteAddress;

    if (request.url !== ENDPOINT_PATH) return sendJson(response, 404, { error: 'Not found.' });
    if (request.method !== 'POST') return sendJson(response, 405, { error: 'Method not allowed.' });
    if (remoteAddress !== HOST && remoteAddress !== `::ffff:${HOST}`) {
      return sendJson(response, 403, { error: 'Forbidden.' });
    }
    if (request.headers.host !== `${HOST}:${port}` || Object.hasOwn(request.headers, 'origin')) {
      return sendJson(response, 403, { error: 'Forbidden.' });
    }
    const contentType = request.headers['content-type'];
    if (typeof contentType !== 'string' || contentType.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      return sendJson(response, 415, { error: 'Content type must be application/json.' });
    }
    if (!matchesBearerToken(request.headers.authorization, token, tokenDigest)) {
      return sendJson(response, 401, { error: 'Unauthorized.' });
    }

    let body;
    try {
      body = await readRequestBody(request);
    } catch (error) {
      return sendJson(response, error.statusCode || 400, { error: error.message || 'Invalid request body.' });
    }

    let parsed;
    try {
      parsed = JSON.parse(body);
    } catch {
      return sendJson(response, 400, { error: 'Invalid JSON request.' });
    }

    const validated = validateAgentTestRequest(parsed);
    if (!validated.ok) return sendJson(response, 400, { error: validated.error });

    const handler = Object.hasOwn(handlers, validated.command) ? handlers[validated.command] : null;
    if (typeof handler !== 'function') return sendJson(response, 501, { error: 'Command handler is unavailable.' });

    try {
      const result = await handler({ command: validated.command, ...validated.args });
      return sendJson(response, 200, result === undefined ? {} : result);
    } catch (error) {
      const errorCode = typeof error?.errorCode === 'string' && AGENT_TEST_CONTEXT_ERROR_CODES.has(error.errorCode)
        ? error.errorCode
        : undefined;
      if ((validated.command === 'inspect' || validated.command === 'prepare') && errorCode) {
        return sendJson(response, 200, { ok: false, errorCode });
      }
      return sendJson(response, 500, { error: 'Command failed.' });
    }
  });

  return {
    get address() {
      const address = server.address();
      return address && typeof address === 'object' ? { host: HOST, port: address.port } : null;
    },
    async start() {
      if (startPromise) return startPromise;
      startPromise = (async () => {
        const listening = new Promise((resolve, reject) => {
          const onError = (error) => reject(error);
          server.once('error', onError);
          server.listen(0, HOST, () => {
            server.off('error', onError);
            resolve();
          });
        });
        try {
          await listening;
          const address = server.address();
          if (!address || typeof address !== 'object') throw new Error('Agent test bridge did not bind.');
          const endpoint = { host: HOST, port: address.port, token, pid: process.pid };
          await fs.mkdir(path.dirname(tokenFilePath), { recursive: true });
          await fs.writeFile(tokenFilePath, JSON.stringify(endpoint), { encoding: 'utf8', mode: 0o600 });
          endpointFileWritten = true;
          return { host: HOST, port: address.port };
        } catch (error) {
          if (server.listening) await new Promise((resolve) => server.close(resolve));
          throw error;
        }
      })();
      return startPromise;
    },
    async close() {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        if (server.listening) await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
        if (endpointFileWritten) {
          await fs.rm(tokenFilePath, { force: true });
          endpointFileWritten = false;
        }
      })();
      return closePromise;
    }
  };
}

module.exports = { createAgentTestBridge };
