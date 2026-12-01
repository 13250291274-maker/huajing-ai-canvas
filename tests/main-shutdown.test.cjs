const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const mainSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');

test('before-quit drains storage even when no bridge is running', () => {
  const start = mainSource.indexOf("app.on('before-quit'");
  const end = mainSource.indexOf('\n  });', start);
  const handler = start >= 0 && end > start ? mainSource.slice(start, end) : '';

  assert.ok(handler, 'main must define before-quit shutdown handling');
  assert.match(handler, /event\.preventDefault\(\)/);
  assert.match(handler, /if \(shutdownComplete\) return/);
  assert.match(handler, /if \(shutdownInProgress\) return/);
  assert.match(handler, /await workbenchExportSink\.shutdown\(\)/);
  assert.match(handler, /storage\?\.close\(\)/);
  assert.match(handler, /await Promise\.all/);
  assert.match(handler, /shutdownComplete = true;[\s\S]*app\.quit\(\);/);
  assert.doesNotMatch(handler, /if \(\(!photoshopBridge && !agentTestBridge\)/);
});

test('before-quit drains workbench exports before closing bridges and storage', () => {
  const start = mainSource.indexOf("app.on('before-quit'");
  const end = mainSource.indexOf('\n  });', start);
  const handler = start >= 0 && end > start ? mainSource.slice(start, end) : '';
  assert.match(handler, /workbenchExportSink\.shutdown\(\)/);
  const exportShutdown = handler.indexOf('workbenchExportSink.shutdown()');
  const bridgeShutdown = handler.indexOf('bridge.close()');
  const storageShutdown = handler.indexOf('storage?.close()');
  const completed = handler.indexOf('shutdownComplete = true;');
  const quit = handler.indexOf('app.quit()');
  assert.ok(exportShutdown >= 0 && bridgeShutdown > exportShutdown && storageShutdown > exportShutdown,
    'export jobs must drain before other bridges and storage close');
  assert.ok(completed > storageShutdown && quit > completed, 'shutdown completes and quits only after all drains finish');
});

test('closing the last canvas waits for the renderer workbench drain before destroying its window', () => {
  const start = mainSource.indexOf("function createCanvasWindow(");
  const end = mainSource.indexOf("\nfunction createBackgroundWindow", start);
  const factory = start >= 0 && end > start ? mainSource.slice(start, end) : '';
  assert.match(factory, /createdWindow\.on\('close'/);
  assert.match(factory, /event\.preventDefault\(\)/);
  assert.match(factory, /executeJavaScript\([\s\S]*?prepareForShutdown/);
  assert.match(factory, /createdWindow\.close\(\)/);
});
