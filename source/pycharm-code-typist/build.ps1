param(
    [string]$IdeHome = 'D:\app\PyCharm 2023.3.7'
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$javac = Join-Path $IdeHome 'jbr\bin\javac.exe'
$classes = Join-Path $root 'build\classes'
$dist = Join-Path $root 'build\dist'
$plugin = Join-Path $root 'build\package\CodeTypist'
if (-not (Test-Path -LiteralPath $javac)) { throw "PyCharm JDK not found: $javac" }
$jars = Get-ChildItem -LiteralPath (Join-Path $IdeHome 'lib') -Filter '*.jar' -Recurse
if (-not $jars) { throw "PyCharm SDK jars not found" }
$classPath = ($jars | ForEach-Object DirectoryName | Sort-Object -Unique |
    ForEach-Object { Join-Path $_ '*' }) -join ';'
if (Test-Path -LiteralPath $classes) {
    $resolved = (Resolve-Path -LiteralPath $classes).Path
    $expected = [System.IO.Path]::GetFullPath((Join-Path $root 'build\classes'))
    if ($resolved -ne $expected -or
        ((Get-Item -LiteralPath $classes).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing to clean unexpected classes directory: $resolved"
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $classes, $dist, (Join-Path $plugin 'lib') | Out-Null
$source = Get-ChildItem -LiteralPath (Join-Path $root 'src\main\java\local\typist') -Filter '*.java' | ForEach-Object FullName
& $javac --release 17 -encoding UTF-8 -cp $classPath -d $classes $source
if ($LASTEXITCODE -ne 0) { throw "Compilation failed" }
$jarFile = Join-Path $plugin 'lib\code-typist.jar'
$resources = Join-Path $root 'src\main\resources'
Copy-Item -LiteralPath (Join-Path $resources 'META-INF') -Destination $classes -Recurse -Force
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
function New-PortableZip([string]$folder, [string]$destination, [string]$prefix) {
    $archive = [System.IO.Compression.ZipFile]::Open($destination, [System.IO.Compression.ZipArchiveMode]::Create)
    try {
        Get-ChildItem -LiteralPath $folder -File -Recurse | ForEach-Object {
            $name = $prefix + $_.FullName.Substring($folder.Length).TrimStart('\').Replace('\', '/')
            $entry = $archive.CreateEntry($name)
            $inputStream = [System.IO.File]::OpenRead($_.FullName)
            $outputStream = $entry.Open()
            try { $inputStream.CopyTo($outputStream) }
            finally { $inputStream.Dispose(); $outputStream.Dispose() }
        }
    } finally { $archive.Dispose() }
}
if (Test-Path -LiteralPath $jarFile) { Remove-Item -LiteralPath $jarFile }
New-PortableZip $classes $jarFile ''
[xml]$descriptor = Get-Content -LiteralPath (Join-Path $resources 'META-INF\plugin.xml') -Raw -Encoding UTF8
$version = $descriptor.'idea-plugin'.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid plugin version: $version" }
$zip = Join-Path $dist "CodeTypist-$version.zip"
if (Test-Path -LiteralPath $zip) { Remove-Item -LiteralPath $zip }
New-PortableZip $plugin $zip 'CodeTypist/'
Write-Output "Built $zip"
