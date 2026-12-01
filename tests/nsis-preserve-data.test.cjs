const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const root = path.join(__dirname, "..");
const config = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8");
const includePath = path.join(root, "build", "installer.nsh");
const templatePath = path.join(root, "node_modules", "app-builder-lib", "templates", "nsis", "uninstaller.nsh");
const installUtilPath = path.join(root, "node_modules", "app-builder-lib", "templates", "nsis", "include", "installUtil.nsh");
const installerNsh = fs.readFileSync(includePath, "utf8");

function macroBody(name) {
  const match = installerNsh.match(new RegExp(`^!macro ${name}\\r?\\n([\\s\\S]*?)^!macroend`, "m"));
  assert.ok(match, `Expected ${name} macro in build/installer.nsh`);
  return match[1];
}

function removeFilesBranches() {
  const source = macroBody('customRemoveFiles');
  const updateStart = source.indexOf("${if} ${isUpdated}");
  const elseStart = source.indexOf("${else}", updateStart);
  const recursiveRemoval = source.indexOf("SetOutPath $TEMP", updateStart);
  const updateEnd = source.lastIndexOf("${endIf}", recursiveRemoval);
  const uninstallEnd = elseStart >= 0 ? source.indexOf("${endIf}", elseStart) : -1;

  return {
    update: updateStart >= 0
      ? source.slice(updateStart, elseStart >= 0 ? elseStart : updateEnd)
      : '',
    uninstall: elseStart >= 0 && uninstallEnd >= 0
      ? source.slice(elseStart + "${else}".length, uninstallEnd)
      : '',
    source,
  };
}

function labelBody(source, label, nextLabel) {
  const start = source.indexOf(`${label}:`);
  const end = source.indexOf(`${nextLabel}:`, start + label.length + 1);
  assert.ok(start >= 0, `Expected ${label} label`);
  assert.ok(end >= 0, `Expected ${nextLabel} label after ${label}`);
  return source.slice(start + label.length + 1, end);
}

test("keeps the assisted NSIS installer and existing upgrade data-preservation flow", () => {
  assert.match(config, /oneClick:\s*false/);
  assert.match(config, /allowToChangeInstallationDirectory:\s*true/);
  assert.match(config, /include:\s*build\/installer\.nsh/);
  assert.ok(fs.existsSync(includePath), "the configured NSIS include must exist");

  const include = fs.readFileSync(includePath, "utf8");
  const template = fs.readFileSync(templatePath, "utf8");
  const installUtil = fs.readFileSync(installUtilPath, "utf8");
  assert.match(template, /!ifmacrodef customRemoveFiles[\s\S]*?!insertmacro customRemoveFiles[\s\S]*?!else[\s\S]*?RMDir \/r \$INSTDIR/);
  assert.match(installUtil, /StrCpy \$0 "\$0 --updated"/);
  assert.match(installUtil, /ExecWait .*\$uninstallerFileNameTemp.*\/KEEP_APP_DATA \$0 _\?=\$installationDir/);
  assert.match(include, /!macro customRemoveFiles/);
  assert.match(include, /\$\{if\} \$\{isUpdated\}[\s\S]*?GetTempFileName \$R9 "\$INSTDIR\\\.\."[\s\S]*?Rename "\$INSTDIR\\data" "\$R9"/);
  assert.match(include, /Rename "\$R9" "\$INSTDIR\\data"/);
  assert.match(include, /SetOutPath \$TEMP[\s\S]*?RMDir \/r \$INSTDIR/);
  assert.doesNotMatch(include, /GetTempFileName \$R9 "\$TEMP/);

  const moveData = include.indexOf('Rename "$INSTDIR\\data" "$R9"');
  const atomicRemoval = include.indexOf("Call un.atomicRMDir");
  const recursiveRemoval = include.indexOf("RMDir /r $INSTDIR");
  const restoreData = include.lastIndexOf('Rename "$R9" "$INSTDIR\\data"');
  assert.ok(moveData >= 0 && moveData < atomicRemoval);
  assert.ok(atomicRemoval < recursiveRemoval && recursiveRemoval < restoreData);
  assert.match(include, /dataBackupFailed:[\s\S]*Abort `Can't preserve/);
  assert.match(include, /\$\{endIf\}\s+SetOutPath \$TEMP\r?\n\s+RMDir \/r \$INSTDIR/);
});

test("reports when rollback cannot restore install-drive data", () => {
  const include = fs.readFileSync(includePath, "utf8");
  const rollbackStart = include.indexOf("Call un.restoreFiles");
  const rollbackEnd = include.indexOf("Abort `Can't rename", rollbackStart);
  const rollback = include.slice(rollbackStart, rollbackEnd);

  assert.ok(rollbackStart >= 0 && rollbackEnd > rollbackStart);
  assert.match(rollback, /ClearErrors\s+Rename "\$R9" "\$INSTDIR\\data"\s+IfErrors dataRestoreFailed/);
});

test("checks every application file while restoring an interrupted upgrade", () => {
  const include = fs.readFileSync(includePath, "utf8");
  const restoreStart = include.indexOf("Function un.restoreFilesChecked");
  const restoreEnd = include.indexOf("FunctionEnd", restoreStart);
  const restore = include.slice(restoreStart, restoreEnd);
  const rollbackStart = include.indexOf("Call un.atomicRMDir");
  const rollbackEnd = include.indexOf("Abort `Can't rename", rollbackStart);
  const rollback = include.slice(rollbackStart, rollbackEnd);

  assert.ok(restoreStart >= 0 && restoreEnd > restoreStart);
  assert.match(restore, /ClearErrors\s+CreateDirectory .*\s+IfErrors/);
  assert.match(restore, /ClearErrors\s+Rename .*\s+IfErrors/);
  assert.match(restore, /Call un\.restoreFilesChecked/);
  assert.match(rollback, /Call un\.restoreFilesChecked[\s\S]*?\$R0 != "0"[\s\S]*?Abort `Can't restore previous installation files/);
});

test("normal uninstall moves app data to its sibling before recursively deleting the install directory", () => {
  const { uninstall, source } = removeFilesBranches();
  const move = uninstall.indexOf('Rename "$INSTDIR\\data" "$INSTDIR.data-retained"');
  const remove = source.indexOf("RMDir /r $INSTDIR");

  assert.match(uninstall, /IfFileExists "\$INSTDIR\\data" uninstallRetentionHasData uninstallRetentionDone/);
  assert.ok(move >= 0, "Expected data to move to $INSTDIR.data-retained");
  assert.ok(remove > move, "Expected recursive removal after the data move");
});

test("normal uninstall aborts on an existing retained-data sidecar before changing either copy", () => {
  const { uninstall } = removeFilesBranches();

  assert.match(uninstall, /IfFileExists "\$INSTDIR\.data-retained" uninstallRetentionCollision uninstallRetentionMove/);
  const collision = labelBody(uninstall, "uninstallRetentionCollision", "uninstallRetentionMoveFailed");
  assert.match(collision, /\bAbort\b/);
  assert.doesNotMatch(collision, /\b(?:Rename|Delete|RMDir)\b/);
});

test("update removal keeps the existing atomic data backup and restore flow", () => {
  const { update } = removeFilesBranches();
  const backup = update.indexOf('Rename "$INSTDIR\\data" "$R9"');
  const atomicRemoval = update.indexOf("Call un.atomicRMDir");
  const restore = update.indexOf('Rename "$R9" "$INSTDIR\\data"', atomicRemoval);

  assert.match(update, /GetTempFileName \$R9 "\$INSTDIR\\\.\."/);
  assert.ok(backup >= 0, "Expected existing app data to be moved to the temporary backup");
  assert.ok(atomicRemoval > backup, "Expected atomic removal after the data backup");
  assert.ok(restore > atomicRemoval, "Expected the data backup to be restored after atomic removal");
});

test("same-path reinstall restores retained data only when the new data path is absent", () => {
  const install = macroBody("customInstall");

  assert.match(install, /IfFileExists "\$INSTDIR\.data-retained" installRetentionPresent installRetentionDone/);
  assert.match(install, /IfFileExists "\$INSTDIR\\data" installRetentionCollision installRetentionRestore/);
  assert.match(install, /Rename "\$INSTDIR\.data-retained" "\$INSTDIR\\data"/);
});

test("same-path reinstall leaves both data locations untouched when the new data path already exists", () => {
  const install = macroBody("customInstall");
  const collision = labelBody(install, "installRetentionCollision", "installRetentionRestore");

  assert.match(collision, /Goto installRetentionDone/);
  assert.doesNotMatch(collision, /\b(?:Rename|Delete|RMDir)\b/);
});
