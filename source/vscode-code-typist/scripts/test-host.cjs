const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const root = path.resolve(__dirname, '..');
const work = path.join(fs.mkdtempSync(path.join(process.platform === 'darwin' ? '/tmp' : require('os').tmpdir(),'ct-')), `host-${Date.now()}`);
const workspace = path.join(work, 'workspace');
const userData = path.join(work, 'user-data');
const extensions = path.join(work, 'extensions');
for (const dir of [workspace, extensions, path.join(userData, 'User')]) fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(userData, 'User', 'settings.json'), JSON.stringify({
  'security.workspace.trust.enabled': false,
  'workbench.startupEditor': 'none',
  'window.restoreWindows': 'none',
  'update.mode': 'none',
  'extensions.autoUpdate': false,
  'telemetry.telemetryLevel': 'off',
  'editor.autoIndent': 'full',
  'editor.autoClosingBrackets': 'always',
  'editor.autoClosingQuotes': 'always',
  'files.autoSave': 'off',
  'git.openRepositoryInParentFolders': 'never',
  'workbench.secondarySideBar.defaultVisibility': 'hidden'
}));
const executable = process.env.CODE_TYPIST_VSCODE || (process.platform === 'darwin' ? '/Applications/Visual Studio Code.app/Contents/MacOS/Code' : undefined) || 'D:\\app\\IDEA\\Microsoft VS Code\\Code.exe';
const installed = process.argv.includes('--installed');
const harness = path.join(work, 'harness');
if (installed) {
  fs.mkdirSync(harness, { recursive: true });
  fs.writeFileSync(path.join(harness, 'package.json'), JSON.stringify({
    name: 'typist-test-harness', publisher: 'local-typist', version: '1.0.0', engines: { vscode: '^1.95.0' }
  }));
}
async function installPackage() {
  const home = path.dirname(executable);
  const candidates = [path.dirname(home), home, ...fs.readdirSync(home, { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => path.join(home, entry.name))];
  const cli = candidates.map(dir => path.join(dir, process.platform === 'darwin' ? 'Resources' : 'resources', 'app', 'out', 'cli.js')).find(file => fs.existsSync(file));
  if (!cli) throw new Error('Cannot locate the installed VS Code CLI');
  await new Promise((resolve, reject) => {
    const child = spawn(executable, [
      cli, '--install-extension', path.join(root, 'dist', `code-typist-${require('../package.json').version}.vsix`),
      '--user-data-dir', userData, '--extensions-dir', extensions, '--force'
    ], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, windowsHide: true, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code => code === 0 ? resolve() : reject(new Error(`VSIX installation failed: ${code}`)));
  });
}
async function run(phase) {
  if (phase === 'restart') {
    fs.writeFileSync(path.join(userData, 'User', 'keybindings.json'), JSON.stringify([
      { key: 'ctrl+alt+r', command: 'codeTypist.start', when: 'editorTextFocus' }
    ]));
  }
  const port = await new Promise(resolve => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
  const env = { ...process.env, CODE_TYPIST_TEST_WORKSPACE: workspace, CODE_TYPIST_TEST_PHASE: phase,
    CODE_TYPIST_TEST_CDP: String(port) };
  delete env.ELECTRON_RUN_AS_NODE;
  const args = [
    '--new-window', '--skip-welcome', '--skip-release-notes', '--disable-updates',
    '--disable-workspace-trust', ...(installed ? [] : ['--disable-extensions']),
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`, `--extensions-dir=${extensions}`,
    `--extensionDevelopmentPath=${installed ? harness : root}`,
    `--extensionTestsPath=${path.join(root, 'out', 'test', 'host.js')}`,
    workspace
  ];
  await new Promise((resolve, reject) => {
    const child = spawn(executable, args, { env, windowsHide: true, stdio: 'inherit' });
    const timer = setTimeout(() => {
      // Only this isolated test host is terminated on timeout.
      if (process.platform !== 'win32') child.kill();
      else spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true });
      reject(new Error(`Test phase ${phase} timed out; artifacts: ${work}`));
    }, 180_000);
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('exit', code => {
      clearTimeout(timer);
      code === 0 ? resolve() : reject(new Error(`Test phase ${phase} exited ${code}; artifacts: ${work}`));
    });
  });
}
(async () => {
  if (installed) await installPackage();
  await run('initial');
  await run('restart');
  console.log(`Both real VS Code host phases passed. Artifacts: ${work}`);
})().catch(error => { console.error(error); process.exitCode = 1; });
