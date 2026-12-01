# Huajing 2.3.1 Design

## Goal

Ship a stable 2.3.1 build from the verified 2.3.0 source. Protect user data during normal uninstall, isolate preview testing from the stable profile, preserve existing task-routing protections, and update only the selected runtime/tool versions.

## Constraints

- Keep the stable appId, product name, core database v20, workbench database v5, and portable backup format v1.
- Keep legacy slice submission direct; do not add per-tile prompt review.
- Never install or launch the stable release against the user's installed app or real profile in this task.
- Online generation, Photoshop, and real-data recovery remain user acceptance items.
- Do not claim the formal release has passed real-machine acceptance.

## Approaches Considered

1. Keep data inside the installation folder and move it to a sibling sidecar only during normal uninstall. On reinstall to the same location, restore the sidecar only when the new installation has no data. If either side has data, preserve both and stop with a clear message. This keeps the runtime data path and database formats unchanged.
2. Move all runtime data to a new profile location under LocalAppData. This would make uninstall simpler, but it changes the live profile path and requires a broader migration.
3. Leave the installer unchanged and rely on manual snapshots. This does not fix the known normal-uninstall deletion risk.

Choose approach 1 for the smallest compatible repair. A preview-only build uses a unique installer appId and product name, and preview versions skip automatic legacy-profile migration. The final stable package restores the original product identity.

## Components and Tests

- NSIS removal macro: preserve sidecar data for normal uninstall while retaining the existing atomic update path. Cover sidecar collision, normal uninstall, update, and same-path reinstall.
- Packaged path setup: do not migrate legacy user data from preview builds. Cover preview, stable, and development startup.
- Preview installer: use a unique appId and product name; test installation, update, uninstall, and reinstall only with disposable marker files.
- Release metadata: update to 2.3.1, pin Node/npm and direct dependencies, update Electron within the supported 44 line, and preserve the existing builder version.
- Task delivery: audit and retain existing task/run/delivery identity behavior; add a regression only if a concrete missing case is found.
- Artifacts: build the stable Windows installer without running it, create a UTF-8 source ZIP, extract it, check Chinese file names, and verify hashes.

## Acceptance Boundary

Automated tests, source checks, preview installer smoke, stable package build, and archive verification can be completed locally. Real profile recovery, stable installer use, online generation, Photoshop transfer, and daily-use observation require the user and will be listed as pending.