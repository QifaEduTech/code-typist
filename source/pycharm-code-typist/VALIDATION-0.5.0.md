# Code Typist 0.5.0 Validation

Date: 2026-11-04. Paired release: VS Code 0.2.0.
No user IDE configuration, imported snapshots, student source, or published student packages were changed.

## Change

- Restore the active tracked document from the independently persisted imported reference with Ctrl+Alt+/ or the panel action.
- Pause takeover, replace the whole document regardless of selection, create one native undo command, and rebuild its reference mapping.
- Never overwrite the reference or explicitly save the document. IDE auto-save may still apply.
- Refuse missing references, unrelated active files, and read-only documents. An already complete document does not create an undo entry.
- Existing snapshot/tracking formats and configurable shortcuts are preserved. Explicit re-import changes the reference as before.

## Build and Compatibility

- Compiled production sources against PyCharm 2023.3.7 (233.15619.17) and 2026.1.3 (261.25134.203).
- Final ZIP built against the 2023.3.7 SDK with Java 17 target bytecode.
- Both runtimes passed all 437 core checks, including 400 randomized deletion/restoration scenarios.
- JetBrains Plugin Verifier 1.411: Compatible against both SDKs.
- Advisory findings: four experimental WriteIntentReadAction usages; the new SDK also reports eleven deprecated ReadAction usages.
- Full reports: `build/verification-0.5.0/PY-233.15619.17/` and `build/verification-0.5.0/PY-261.25134.203/`.

## Isolated IDE Runtime

`test-threading.ps1` loads the final release ZIP into an isolated 2026.1.3 IDE.
Final run: **28 checks passed**.
Result: `build/threading-261.25134.203-425067126afc4cfbba407a62df208900/result.txt`.

Coverage includes unlocked Swing callbacks, registered action/default shortcut, unsaved-document import,
immediate snapshot persistence, binding, pause, incremental restoration, session reload, full corruption
replacement despite selection, original preservation, one-step undo/redo, no-op undo behavior,
typing after full restoration, empty-file restoration after session reload, read-only/unrelated-file
protection, and unchanged original disk contents.

The test originally created but did not open its project. Native undo listeners therefore did not
receive project document changes, causing the undo assertion to fail. The harness now opens and
registers the isolated project and uses the startup-created session. Native undo assertions pass
without weakening them or injecting fake undo actions. Test classes are absent from the release ZIP.

The 2023.3.7 harness compiles, but its isolated IDE exits with code 7, "No valid license found".
No license bypass was attempted. Latest blocked run:
`build/threading-233.15619.17-fba0d8a7313240a187320e6e66bd79c6/console.log`.

## Limits

- Actual PyCharm GUI key dispatch, OS/input-method conflicts and user third-party plugin combinations were not tested.
- Session reload is tested; a full PyCharm process restart was not automated in this release.
- Native undo restores document text; historical ambiguous provenance across full restore/undo is not guaranteed.
- Compatibility metadata covers 233 through 261, but intermediate releases were not individually tested.
- Original snapshots are local plain text; changing IDE configuration directories requires deliberate migration.

## Artifact

`build/dist/CodeTypist-0.5.0.zip`

SHA256: `2ad97fd67082194bf5c44d3f30576db7c106a22b93ad6aba8580399f527681df`
