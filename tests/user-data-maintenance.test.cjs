'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'user-data-maintenance.cjs');
const maintenance = fs.existsSync(SCRIPT) ? require(SCRIPT) : null;
const USER_SID = 'S-1-5-21-111111111-222222222-333333333-1001';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'huajing-user-data-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const install = path.join(root, 'install');
  const data = path.join(install, 'data');
  const snapshot = path.join(root, 'local-backups', 'snapshot-1');
  fs.mkdirSync(path.join(data, 'profile', 'Partitions', 'persist-chatopens'), { recursive: true });
  fs.mkdirSync(path.join(data, 'downloads'), { recursive: true });
  fs.writeFileSync(path.join(data, 'profile', 'Preferences'), 'session-cookie=fixture-secret\nprompt=fixture-prompt\n');
  fs.writeFileSync(path.join(data, 'profile', 'Partitions', 'persist-chatopens', 'state.bin'), Buffer.from([0, 1, 2, 3]));
  fs.writeFileSync(path.join(data, 'downloads', 'result.png'), Buffer.from([255, 216, 255, 0]));
  fs.mkdirSync(install, { recursive: true });
  fs.mkdirSync(path.dirname(snapshot), { recursive: true });
  return { root, install, data, snapshot };
}

function run(args, overrides = {}) {
  assert.ok(maintenance, 'user-data-maintenance.cjs must export the maintenance runner');
  return maintenance.run(args, {
    appIsRunning: () => false,
    isNetworkPath: () => false,
    runProcess: successfulAclExecutor(),
    ...overrides
  });
}

function allowedDependencies(overrides = {}) {
  return {
    appIsRunning: () => false,
    isNetworkPath: () => false,
    runProcess: successfulAclExecutor(),
    ...overrides
  };
}

function successfulAclExecutor(onCall = () => {}) {
  return (executable, args, options) => {
    onCall({ executable, args, options });
    if (executable.toLowerCase() === 'whoami.exe') {
      return { status: 0, stdout: `"fixture-user","${USER_SID}"\r\n` };
    }
    if (executable.toLowerCase() === 'icacls.exe') return { status: 0, stdout: '' };
    throw new Error(`Unexpected process: ${executable}`);
  };
}

function assertSnapshotRejectsSourceMutation(t, mutate, assertMutation) {
  const paths = fixture(t);
  const priorSnapshot = path.join(path.dirname(paths.snapshot), 'prior-snapshot');
  const priorSnapshotMarker = path.join(priorSnapshot, 'marker.txt');
  fs.mkdirSync(priorSnapshot);
  fs.writeFileSync(priorSnapshotMarker, 'keep this snapshot');
  let processChecks = 0;
  const runProcess = successfulAclExecutor(({ executable }) => {
    if (executable.toLowerCase() === 'icacls.exe') mutate(paths.data);
  });

  assert.throws(
    () => run(['snapshot', '--install', paths.install, '--out', paths.snapshot], {
      appIsRunning: () => ++processChecks === 2,
      runProcess
    }),
    /User data changed during snapshot|ENOENT|no such file/i
  );

  assert.equal(processChecks, 1);
  assert.equal(fs.existsSync(paths.snapshot), false);
  assert.deepEqual(fs.readdirSync(path.dirname(paths.snapshot)), ['prior-snapshot']);
  assert.equal(fs.readFileSync(priorSnapshotMarker, 'utf8'), 'keep this snapshot');
  assertMutation(paths.data);
}

test('help documents the offline snapshot commands and login-session warning', () => {
  const result = spawnSync(process.execPath, [SCRIPT, '--help'], {
    cwd: ROOT,
    encoding: 'utf8',
    windowsHide: true
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /inspect/);
  assert.match(result.stdout, /snapshot/);
  assert.match(result.stdout, /verify/);
  assert.match(result.stdout, /restore/);
  assert.match(result.stdout, /login sessions/i);
  assert.match(result.stdout, /access-controlled.*local|local.*access-controlled/i);
});

test('inspect reports metadata counts without printing file contents or absolute source paths', (t) => {
  const paths = fixture(t);

  const output = run(['inspect', '--install', paths.install]);

  assert.match(output, /3 files/i);
  assert.doesNotMatch(output, /fixture-secret|fixture-prompt/);
  assert.doesNotMatch(output, new RegExp(paths.data.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
});

test('snapshot creates an offline manifest with only relative metadata and verifies every file', (t) => {
  const paths = fixture(t);

  const output = run(['snapshot', '--install', paths.install, '--out', paths.snapshot]);
  const manifestPath = path.join(paths.snapshot, 'manifest.json');
  const manifestText = fs.readFileSync(manifestPath, 'utf8');
  const manifest = JSON.parse(manifestText);

  assert.match(output, /login sessions/i);
  assert.equal(manifest.length, 7);
  for (const entry of manifest) {
    assert.deepEqual(Object.keys(entry).sort(), ['path', 'sha256', 'size', 'type']);
    assert.equal(path.isAbsolute(entry.path), false);
    assert.doesNotMatch(entry.path, /(^|[\\/])\.\.([\\/]|$)/);
    assert.ok(['file', 'directory'].includes(entry.type));
    assert.equal(typeof entry.size, 'number');
    assert.equal(entry.type === 'file' ? /^[a-f0-9]{64}$/.test(entry.sha256) : entry.sha256 === null, true);
  }
  assert.doesNotMatch(manifestText, /fixture-secret|fixture-prompt|session-cookie=/);
  assert.doesNotMatch(manifestText, new RegExp(paths.data.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'));
  assert.match(run(['verify', '--snapshot', paths.snapshot]), /verified/i);
});

test('snapshot rejects a source file added after initial enumeration and cleans staging', (t) => {
  assertSnapshotRejectsSourceMutation(
    t,
    (data) => fs.writeFileSync(path.join(data, 'new-after-copy.txt'), 'keep the new source file'),
    (data) => assert.equal(fs.readFileSync(path.join(data, 'new-after-copy.txt'), 'utf8'), 'keep the new source file')
  );
});

test('snapshot rejects a source file deleted after initial enumeration and preserves the source tree', (t) => {
  assertSnapshotRejectsSourceMutation(
    t,
    (data) => fs.unlinkSync(path.join(data, 'downloads', 'result.png')),
    (data) => assert.equal(fs.existsSync(path.join(data, 'downloads', 'result.png')), false)
  );
});

test('snapshot rejects a source file renamed after initial enumeration and preserves the renamed file', (t) => {
  assertSnapshotRejectsSourceMutation(
    t,
    (data) => fs.renameSync(path.join(data, 'downloads', 'result.png'), path.join(data, 'downloads', 'renamed.png')),
    (data) => assert.deepEqual(
      fs.readFileSync(path.join(data, 'downloads', 'renamed.png')),
      Buffer.from([255, 216, 255, 0])
    )
  );
});

test('snapshot rejects an equal-size source content change after initial enumeration', (t) => {
  assertSnapshotRejectsSourceMutation(
    t,
    (data) => fs.writeFileSync(path.join(data, 'downloads', 'result.png'), Buffer.from([0, 1, 2, 3])),
    (data) => assert.deepEqual(fs.readFileSync(path.join(data, 'downloads', 'result.png')), Buffer.from([0, 1, 2, 3]))
  );
});

test('snapshot rejects a source file size change after initial enumeration', (t) => {
  assertSnapshotRejectsSourceMutation(
    t,
    (data) => fs.writeFileSync(path.join(data, 'downloads', 'result.png'), Buffer.from([9, 8, 7])),
    (data) => assert.deepEqual(fs.readFileSync(path.join(data, 'downloads', 'result.png')), Buffer.from([9, 8, 7]))
  );
});

test('snapshot rejects a source entry type change after initial enumeration', (t) => {
  assertSnapshotRejectsSourceMutation(
    t,
    (data) => {
      fs.unlinkSync(path.join(data, 'downloads', 'result.png'));
      fs.mkdirSync(path.join(data, 'downloads', 'result.png'));
    },
    (data) => assert.equal(fs.statSync(path.join(data, 'downloads', 'result.png')).isDirectory(), true)
  );
});

test('snapshot rechecks the app process after the source tree rescan and removes failed staging', (t) => {
  const paths = fixture(t);
  const priorSnapshot = path.join(path.dirname(paths.snapshot), 'prior-snapshot');
  const priorSnapshotMarker = path.join(priorSnapshot, 'marker.txt');
  fs.mkdirSync(priorSnapshot);
  fs.writeFileSync(priorSnapshotMarker, 'keep this snapshot');
  let processChecks = 0;
  let dataRootEnumerations = 0;
  const originalReaddirSync = fs.readdirSync;
  fs.readdirSync = function (directory, ...args) {
    if (path.resolve(directory) === paths.data) dataRootEnumerations += 1;
    return originalReaddirSync.call(this, directory, ...args);
  };

  try {
    assert.throws(
      () => run(['snapshot', '--install', paths.install, '--out', paths.snapshot], {
        appIsRunning: () => {
          processChecks += 1;
          if (processChecks === 2) assert.equal(dataRootEnumerations, 2, 'the final source tree scan must finish first');
          return processChecks === 2;
        }
      }),
      /close.*画境|running/i
    );
  } finally {
    fs.readdirSync = originalReaddirSync;
  }

  assert.equal(processChecks, 2);
  assert.equal(dataRootEnumerations, 2);
  assert.equal(fs.existsSync(paths.snapshot), false);
  assert.deepEqual(fs.readdirSync(path.dirname(paths.snapshot)), ['prior-snapshot']);
  assert.equal(fs.readFileSync(priorSnapshotMarker, 'utf8'), 'keep this snapshot');
  assert.equal(fs.readFileSync(path.join(paths.data, 'downloads', 'result.png')).length, 4);
});

test('snapshot rejects output inside the installation directory and UNC paths', (t) => {
  const paths = fixture(t);
  const nested = path.join(paths.install, 'data', 'backup');

  assert.throws(
    () => run(['snapshot', '--install', paths.install, '--out', nested]),
    /outside.*installation/i
  );
  assert.throws(
    () => run(['snapshot', '--install', paths.install, '--out', '\\\\server\\share\\backup']),
    /UNC|network/i
  );
  assert.equal(fs.existsSync(nested), false);
});

test('verify rejects mapped network snapshot roots', (t) => {
  const paths = fixture(t);
  run(['snapshot', '--install', paths.install, '--out', paths.snapshot]);

  assert.throws(
    () => run(['verify', '--snapshot', paths.snapshot], {
      isNetworkPath: (value) => value.toLowerCase() === paths.snapshot.toLowerCase()
    }),
    /network/i
  );
});

test('verify rejects changed, missing, and unlisted snapshot files', (t) => {
  const paths = fixture(t);
  run(['snapshot', '--install', paths.install, '--out', paths.snapshot]);

  fs.writeFileSync(path.join(paths.snapshot, 'payload', 'downloads', 'result.png'), 'changed');
  assert.throws(() => run(['verify', '--snapshot', paths.snapshot]), /hash|size.*mismatch/i);

  fs.writeFileSync(path.join(paths.snapshot, 'payload', 'downloads', 'result.png'), Buffer.from([255, 216, 255, 0]));
  fs.writeFileSync(path.join(paths.snapshot, 'payload', 'extra.txt'), 'not in the manifest');
  assert.throws(() => run(['verify', '--snapshot', paths.snapshot]), /unlisted|manifest/i);
});

test('restore verifies first and restores only into a new directory outside installation', (t) => {
  const paths = fixture(t);
  const target = path.join(paths.root, 'restored-data');
  const rejectedTarget = path.join(paths.root, 'must-not-be-created');
  run(['snapshot', '--install', paths.install, '--out', paths.snapshot]);

  fs.writeFileSync(path.join(paths.snapshot, 'payload', 'downloads', 'result.png'), 'tampered');
  assert.throws(
    () => run(['restore', '--install', paths.install, '--snapshot', paths.snapshot, '--to', rejectedTarget]),
    /size|SHA-256/i
  );
  assert.equal(fs.existsSync(rejectedTarget), false);
  fs.writeFileSync(path.join(paths.snapshot, 'payload', 'downloads', 'result.png'), Buffer.from([255, 216, 255, 0]));

  assert.throws(
    () => run(['restore', '--install', paths.install, '--snapshot', paths.snapshot, '--to', path.join(paths.install, 'data', 'restored')]),
    /outside.*installation/i
  );

  assert.match(run(['restore', '--install', paths.install, '--snapshot', paths.snapshot, '--to', target]), /restored/i);
  assert.equal(fs.readFileSync(path.join(target, 'profile', 'Preferences'), 'utf8'), 'session-cookie=fixture-secret\nprompt=fixture-prompt\n');
  assert.deepEqual(fs.readFileSync(path.join(target, 'downloads', 'result.png')), Buffer.from([255, 216, 255, 0]));
  assert.throws(
    () => run(['restore', '--install', paths.install, '--snapshot', paths.snapshot, '--to', target]),
    /new.*nonexistent|already exists/i
  );
});

test('backup and restore refuse to run while the Huajing app process is active', (t) => {
  const paths = fixture(t);
  const target = path.join(paths.root, 'restored-data');
  const running = allowedDependencies({ appIsRunning: () => true });

  assert.throws(() => run(['snapshot', '--install', paths.install, '--out', paths.snapshot], running), /close.*画境|running/i);
  assert.equal(fs.existsSync(paths.snapshot), false);
  run(['snapshot', '--install', paths.install, '--out', paths.snapshot]);
  assert.throws(
    () => run(['restore', '--install', paths.install, '--snapshot', paths.snapshot, '--to', target], running),
    /close.*画境|running/i
  );
  assert.equal(fs.existsSync(paths.snapshot), true);
  assert.equal(fs.existsSync(target), false);
});

test('Windows process check uses an exact Unicode process query and fails closed', (t) => {
  if (process.platform !== 'win32') {
    t.skip('Windows process query is platform-specific.');
    return;
  }

  let call;
  const running = maintenance.isTargetAppRunning((executable, args, options) => {
    call = { executable, args, options };
    return { status: 0, stdout: 'RUNNING\r\n' };
  });

  assert.equal(running, true);
  assert.equal(call.executable.toLowerCase(), 'powershell.exe');
  assert.match(call.args.join(' '), /Win32_Process/);
  assert.match(call.args.join(' '), /画境 AI 画布\.exe/);
  assert.equal(call.options.windowsHide, true);
  assert.equal(
    maintenance.isTargetAppRunning(() => ({ status: 0, stdout: 'STOPPED\r\n' })),
    false
  );
  assert.throws(
    () => maintenance.isTargetAppRunning(() => ({ status: 1, stdout: '' })),
    /safely check/i
  );
});

test('snapshot and restore disable inherited ACLs and grant only the resolved allowed SIDs', (t) => {
  const paths = fixture(t);
  const calls = [];
  const processExecutor = successfulAclExecutor((call) => {
    calls.push(call);
    if (call.executable.toLowerCase() === 'icacls.exe') {
      assert.deepEqual(fs.readdirSync(call.args[0]), [], 'staging directory must be empty when its ACL is restricted');
    }
  });

  run(['snapshot', '--install', paths.install, '--out', paths.snapshot], { runProcess: processExecutor });
  assert.deepEqual(calls.map((call) => call.executable.toLowerCase()), ['whoami.exe', 'icacls.exe']);
  assert.deepEqual(calls[0].args, ['/user', '/fo', 'csv', '/nh']);
  assert.equal(calls[0].options.windowsHide, true);
  assert.deepEqual(calls[1].args.slice(1), [
    '/inheritance:r',
    '/grant:r',
    `*${USER_SID}:(OI)(CI)F`,
    '/grant:r',
    '*S-1-5-18:(OI)(CI)F',
    '/grant:r',
    '*S-1-5-32-544:(OI)(CI)F'
  ]);

  calls.length = 0;
  run(['restore', '--install', paths.install, '--snapshot', paths.snapshot, '--to', path.join(paths.root, 'restored')], {
    runProcess: processExecutor
  });
  assert.deepEqual(calls.map((call) => call.executable.toLowerCase()), ['whoami.exe', 'icacls.exe']);
  assert.deepEqual(calls[1].args.slice(1), [
    '/inheritance:r',
    '/grant:r',
    `*${USER_SID}:(OI)(CI)F`,
    '/grant:r',
    '*S-1-5-18:(OI)(CI)F',
    '/grant:r',
    '*S-1-5-32-544:(OI)(CI)F'
  ]);
});

test('snapshot and restore fail closed and remove permission-failed staging directories', (t) => {
  const paths = fixture(t);
  const parent = path.dirname(paths.snapshot);
  let icaclsCalls = 0;
  const identityFailure = (executable) => {
    if (executable.toLowerCase() === 'whoami.exe') return { status: 1, stdout: '' };
    icaclsCalls += 1;
    return { status: 0, stdout: '' };
  };

  assert.throws(
    () => run(['snapshot', '--install', paths.install, '--out', paths.snapshot], { runProcess: identityFailure }),
    /identity|SID/i
  );
  assert.equal(icaclsCalls, 0);
  assert.deepEqual(fs.readdirSync(parent), []);
  assert.equal(fs.existsSync(paths.snapshot), false);

  run(['snapshot', '--install', paths.install, '--out', paths.snapshot]);
  const icaclsFailure = (executable) => executable.toLowerCase() === 'whoami.exe'
    ? { status: 0, stdout: `"fixture-user","${USER_SID}"\r\n` }
    : { status: 1, stdout: '' };
  const restoreTarget = path.join(paths.root, 'restore-failed');
  assert.throws(
    () => run(['restore', '--install', paths.install, '--snapshot', paths.snapshot, '--to', restoreTarget], {
      runProcess: icaclsFailure
    }),
    /ACL|permission|icacls/i
  );
  assert.equal(fs.existsSync(restoreTarget), false);
  assert.equal(fs.readdirSync(paths.root).some((name) => name.startsWith('.huajing-restore-')), false);
});
