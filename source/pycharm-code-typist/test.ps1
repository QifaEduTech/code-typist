param(
    [string]$IdeHome = 'D:\app\PyCharm 2023.3.7'
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$javac = Join-Path $IdeHome 'jbr\bin\javac.exe'
$java = Join-Path $IdeHome 'jbr\bin\java.exe'
$classes = Join-Path $root 'build\test'
$sources = @(
    (Join-Path $root 'src\main\java\local\typist\Chinese.java'),
    (Join-Path $root 'src\test\java\local\typist\ChineseTest.java'),
    (Join-Path $root 'src\main\java\local\typist\ReferenceTracker.java'),
    (Join-Path $root 'src\main\java\local\typist\DiagnosticLog.java'),
    (Join-Path $root 'src\test\java\local\typist\DiagnosticLogTest.java'),
    (Join-Path $root 'src\test\java\local\typist\ReferenceTrackerTest.java')
)
& $javac --release 17 -encoding UTF-8 -d $classes $sources
if ($LASTEXITCODE -ne 0) { throw 'Test compilation failed' }
& $java -cp $classes local.typist.ReferenceTrackerTest
if ($LASTEXITCODE -ne 0) { throw 'Reference tracking tests failed' }
& $java -cp $classes local.typist.DiagnosticLogTest
if ($LASTEXITCODE -ne 0) { throw 'Diagnostic tests failed' }

Copy-Item -LiteralPath (Join-Path $root 'src/main/resources/META-INF') -Destination $classes -Recurse -Force
& $java -cp $classes local.typist.ChineseTest
if ($LASTEXITCODE -ne 0) { throw 'Chinese tests failed' }
