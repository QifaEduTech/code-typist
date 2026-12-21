param(
    [string]$IdeHome = "$PSScriptRoot\build\sdk\pycharm-2026.1.3",
    [string]$PluginZip = "$PSScriptRoot\build\dist\CodeTypist-0.8.0.zip",
    [switch]$LegacyImportProbe
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$IdeHome = (Resolve-Path -LiteralPath $IdeHome).Path
$info = Get-Content -LiteralPath (Join-Path $IdeHome 'product-info.json') -Raw | ConvertFrom-Json
$launch = $info.launch | Where-Object { $_.os -eq 'Windows' -and $_.arch -eq 'amd64' } | Select-Object -First 1
$run = Join-Path $root ('build\threading-' + $info.buildNumber + '-' + [Guid]::NewGuid().ToString('N'))
$classes = Join-Path $run 'test-classes'
$plugins = Join-Path $run 'plugins'
$testLib = Join-Path $plugins 'ThreadingTests\lib'
New-Item -ItemType Directory -Force -Path $classes, $testLib | Out-Null
Expand-Archive -LiteralPath $PluginZip -DestinationPath $plugins
$classpath = (Get-ChildItem -LiteralPath (Join-Path $IdeHome 'lib') -Filter '*.jar' -Recurse |
    ForEach-Object DirectoryName | Sort-Object -Unique |
    ForEach-Object { Join-Path $_ '*' }) -join ';'
$sources = Get-ChildItem -LiteralPath (Join-Path $root 'src\integration\java') -Filter '*.java' -Recurse |
    ForEach-Object FullName
& (Join-Path $IdeHome 'jbr\bin\javac.exe') --release 17 -encoding UTF-8 -cp $classpath -d $classes $sources
if ($LASTEXITCODE -ne 0) { throw 'Threading test compilation failed' }
Copy-Item -LiteralPath (Join-Path $root 'src\integration\resources\META-INF') -Destination $classes -Recurse
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($classes, (Join-Path $testLib 'threading-tests.jar'))
$bootClassPath = ($launch.bootClassPathJarNames | ForEach-Object { Join-Path $IdeHome "lib\$_" }) -join ';'
$vm = @('-Xmx1536m', '-ea', '-Djava.awt.headless=true', "-Didea.home.path=$IdeHome",
    "-Didea.config.path=$run\config", "-Didea.system.path=$run\system",
    "-Didea.plugins.path=$plugins", "-Didea.log.path=$run\log", "-Dtypist.test.root=$run",
    '-Didea.initially.ask.config=false', '-Djb.consents.confirmation.enabled=false',
    '-Didea.load.plugins.id=local.code.typist.threading.test,local.code.typist',
    '-Didea.trust.all.projects=true')
$vm += @($launch.additionalJvmArguments | ForEach-Object { $_.Replace('%IDE_HOME%', $IdeHome) })
if ([int]($info.buildNumber.Split('.')[0]) -ge 261) { $vm += '-Dtypist.test.requireUnlocked=true' }
if ($LegacyImportProbe) { $vm += '-Dtypist.test.legacyImportProbe=true' }
$vm += @('-cp', $bootClassPath, $launch.mainClass, 'code-typist-threading-test')
Write-Output "Isolated test directory: $run"
& (Join-Path $IdeHome 'jbr\bin\java.exe') @vm *> (Join-Path $run 'console.log')
$exit = $LASTEXITCODE
if (Test-Path -LiteralPath (Join-Path $run 'result.txt')) { Get-Content -LiteralPath (Join-Path $run 'result.txt') }
if ($exit -ne 0) {
    Get-Content -LiteralPath (Join-Path $run 'console.log') -Tail 80
    throw "Threading test failed: $exit ($run)"
}
if (-not (Test-Path -LiteralPath (Join-Path $run 'result.txt'))) { throw "Missing test result: $run" }
$logPath = Join-Path $run 'log\idea.log'
if (Test-Path -LiteralPath $logPath) {
    $errors = Select-String -LiteralPath $logPath -Pattern 'Read access is allowed|Write access is allowed|must be called.*read|AWT events are not allowed|Write-unsafe context'
    if ($errors) { $errors; throw 'IDE reported a thread-access violation' }
}
