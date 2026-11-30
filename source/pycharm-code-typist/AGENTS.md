# Code Typist Maintenance

- Keep user-facing features and default shortcuts in sync with `../vscode-code-typist`.
- Update and package both editor plugins for future feature changes. Document any platform-specific limitation explicitly.
- Maintain PyCharm 2023.3.7 (233) and 2026.1.3 (261) compatibility; compile against both SDKs and verify the final Java 17 artifact against both.
- Preserve imported reference snapshots and storage compatibility on upgrade. Target edits and full restore must never re-import the damaged document over the reference.
- Full restore uses Ctrl+Alt+/, pauses takeover, supports native undo, and does not explicitly save the target document.
- Run core tests and available isolated IDE tests. Report license/UI limitations honestly.
- These independent plugins are not part of the student project synchronization release.
