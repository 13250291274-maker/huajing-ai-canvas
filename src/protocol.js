'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { protocol } = require('electron');

const CANVAS_ROOT = path.resolve(__dirname, '..', 'renderer', 'canvas');
let handlerRegistered = false;

function registerJsbScheme() {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'jsb',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: false,
        stream: true
      }
    }
  ]);
}

function isPathInside(rootPath, candidatePath) {
  const relative = path.relative(rootPath, candidatePath);
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function responseFor(status, body) {
  return new Response(body, {
    status,
    headers: {
      'cache-control': 'no-store',
      'content-type': 'text/plain; charset=utf-8',
      'x-content-type-options': 'nosniff'
    }
  });
}

function contentTypeFor(filePath) {
  switch (path.extname(filePath).toLowerCase()) {
    case '.html':
      return 'text/html; charset=utf-8';
    case '.js':
    case '.mjs':
      return 'text/javascript; charset=utf-8';
    case '.css':
      return 'text/css; charset=utf-8';
    case '.json':
      return 'application/json; charset=utf-8';
    case '.svg':
      return 'image/svg+xml';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.webp':
      return 'image/webp';
    case '.ico':
      return 'image/x-icon';
    default:
      return 'application/octet-stream';
  }
}

async function handleCanvasRequest(request) {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return responseFor(405, 'Method not allowed');
  }

  let requestUrl;
  try {
    requestUrl = new URL(request.url);
  } catch {
    return responseFor(400, 'Invalid jsb URL');
  }

  if (requestUrl.protocol !== 'jsb:' || requestUrl.hostname.toLowerCase() !== 'canvas') {
    return responseFor(404, 'Unknown jsb resource');
  }

  let relativePath;
  try {
    relativePath = decodeURIComponent(requestUrl.pathname).replace(/^\/+/, '') || 'index.html';
  } catch {
    return responseFor(400, 'Invalid resource path');
  }

  if (relativePath.includes('\0')) {
    return responseFor(400, 'Invalid resource path');
  }

  const requestedPath = path.resolve(CANVAS_ROOT, relativePath);
  if (!isPathInside(CANVAS_ROOT, requestedPath)) {
    return responseFor(403, 'Resource outside canvas root');
  }

  let realRoot;
  let realPath;
  try {
    [realRoot, realPath] = await Promise.all([
      fs.realpath(CANVAS_ROOT),
      fs.realpath(requestedPath)
    ]);
  } catch {
    return responseFor(404, 'Canvas resource not found');
  }

  if (!isPathInside(realRoot, realPath)) {
    return responseFor(403, 'Resource outside canvas root');
  }

  let stats;
  try {
    stats = await fs.stat(realPath);
  } catch {
    return responseFor(404, 'Canvas resource not found');
  }
  if (!stats.isFile()) {
    return responseFor(404, 'Canvas resource not found');
  }

  if (request.method === 'HEAD') {
    return new Response(null, {
      status: 200,
      headers: {
        'cache-control': 'no-store',
        'content-type': contentTypeFor(realPath),
        'x-content-type-options': 'nosniff'
      }
    });
  }

  let contents;
  try {
    contents = await fs.readFile(realPath);
  } catch {
    return responseFor(404, 'Canvas resource not found');
  }
  return new Response(contents, {
    status: 200,
    headers: {
      'cache-control': 'no-store',
      'content-security-policy': "default-src 'self'; img-src 'self' https: data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https: data: blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
      'content-type': contentTypeFor(realPath),
      'x-content-type-options': 'nosniff'
    }
  });
}

function registerCanvasProtocol() {
  if (handlerRegistered) return;
  protocol.handle('jsb', handleCanvasRequest);
  handlerRegistered = true;
}

module.exports = {
  registerCanvasProtocol,
  registerJsbScheme
};
