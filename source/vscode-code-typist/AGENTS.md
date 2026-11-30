# Code Typist Maintenance

- Keep user-facing features and default shortcuts in sync with `../pycharm-code-typist`.
- Update and package both editor plugins for future feature changes. Document any platform-specific limitation explicitly.
- PyCharm targets are 2023.3.7 and 2026.1.3; the VS Code minimum version is declared in package.json.
- Preserve imported reference snapshots and storage compatibility on upgrade. Target edits and full restore must never re-import the damaged document over the reference.
- Full restore uses Ctrl+Alt+/, pauses takeover, supports native undo, and does not explicitly save the target document.
- Update generated keybindings through scripts/keybindings.cjs. Run unit tests and installed-VSIX host tests, including actual restart.
- These independent plugins are not part of the student project synchronization release.
