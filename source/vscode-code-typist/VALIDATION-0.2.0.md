# Code Typist VS Code 0.2.0 Validation

Date: 2026-11-04. Paired release: PyCharm 0.5.0 for 2023.3.7 and 2026.1.3.
No user IDE configuration, original snapshots, student source, or published student packages were changed.
Tests installed the extension only into isolated test profiles.

## Change

- New Chinese full-reference restore command and panel action, with Ctrl+Alt+/ by default.
- Restore the active imported/tracked document, not a background or unrelated file.
- Pause takeover and cancel queued input before replacement; await an in-flight edit.
- Replace the entire document in one native undo unit, rebuild the mapping, and remain paused.
- Preserve the independently saved reference. Explicit re-import still intentionally replaces the reference.
- Do not explicitly save the target. VS Code auto-save may still apply.
- Normalize reference line endings to the target's existing EOL convention.
- Missing reference and unsupported/untracked documents are refused; identical contents cause no new undo entry.
- Recheck reference identity before replacement and after the asynchronous edit.
- Keep existing storage and custom keybindings. No cross-IDE synchronization is introduced.

## Core and Installed Package Tests

- TypeScript compilation passed; the manifest still declares desktop VS Code ^1.95.0.
- `npm test`: **412 passed**, including 400 seeded randomized restoration scenarios.
- `npm run package`: final VSIX contains eight entries, without tests, dependencies, maintenance rules or validation reports.
- `npm run test:package`: final VSIX successfully installed in an isolated VS Code **1.131.0** profile.
- **14 initial test groups and one actual-process-restart group passed.**
- Final results: `test-work/host-1793756830170/workspace/result-initial.json` and `result-restart.json`.

Coverage includes full restore with LF/CRLF, Chinese/Unicode, selection, one-step undo/redo,
no-op undo behavior, subsequent incremental typing, missing-reference and unrelated-target refusal,
queued/in-flight typing, original snapshot preservation, closed/reopened documents, and an actual
new VS Code process loading the reference then restoring an empty document.

Real renderer keyboard events exercise Ctrl+Alt+/ and Ctrl+Z as well as existing start/pause,
letter triggering, ordinary-key blocking, panel opening and custom shortcuts.
The test uses a separately installed extension, not only direct calls to a source controller.

Panel screenshots are in the result directory. The equivalent prior final-package candidate at
`test-work/host-1793756685242/workspace/panel-compact.png` was visually inspected at 1000x700:
the Chinese restore action and surrounding controls are visible without overlap.
Subsequent changes only added a reference-identity guard and updated the README.

## Limits

- VS Code 1.95 through 1.130, macOS/Linux, remote environments and third-party keyboard extensions were not individually tested.
- Windows physical keyboard/input-method conflicts and actual Alt+Tab focus behavior need local acceptance.
- A simultaneous re-import during the edit await has a defensive identity check but no dedicated deterministic race test.
- The host emits unrelated bundled Mermaid API-proposal and Node url.parse deprecation warnings.
- Native undo restores document contents; full restore resets the live mapping, not historical ambiguous provenance.
- Reference storage is local plain text and is not a hardware-level guarantee against power loss.

## Artifact

`dist/code-typist-0.2.0.vsix`

SHA256: `318ae90129d43caac470f89f753c378a1c45d53426fa3e5c2adc1ee153f2e6fa`
