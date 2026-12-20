$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Core' -or -not $IsWindows -or -not [Environment]::Is64BitProcess) {
  throw 'The Windows x64 process guard requires a PowerShell Core x64 build host.'
}
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$source = Join-Path $root 'native/windows-contained-program/host-job-guard.cs'
$framework = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319'
$stage = Join-Path $root 'build/windows-host-programs/x64'
$null = New-Item -ItemType Directory -Force -Path $stage
$syntax = New-Object Text.UTF8Encoding($false)
foreach ($library in 'Microsoft.CodeAnalysis.dll','Microsoft.CodeAnalysis.CSharp.dll') {
  [void][Reflection.Assembly]::LoadFrom((Join-Path $PSHOME $library))
}
$tree = [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText(
  [IO.File]::ReadAllText($source), [Microsoft.CodeAnalysis.CSharp.CSharpParseOptions]::Default,
  'EveHostJobGuard.cs', $syntax, [Threading.CancellationToken]::None
)
$trees = [Microsoft.CodeAnalysis.SyntaxTree[]]@($tree)
$refs = [Microsoft.CodeAnalysis.MetadataReference[]]@((Join-Path $framework 'mscorlib.dll'), (Join-Path $framework 'System.dll'), (Join-Path $framework 'System.Core.dll') |
  ForEach-Object { [Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile($_) })
$options = ([Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new([Microsoft.CodeAnalysis.OutputKind]::ConsoleApplication)).
  WithOptimizationLevel([Microsoft.CodeAnalysis.OptimizationLevel]::Release).
  WithDeterministic($true).WithPlatform([Microsoft.CodeAnalysis.Platform]::X64)
function Compile-Guard([string]$File) {
  $compile = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create('EveHostJobGuard', $trees, $refs, $options)
  $stream = [IO.File]::Open($File, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try {
    $result = $compile.Emit($stream)
    if (!$result.Success) { throw (($result.Diagnostics | Out-String).Trim()) }
  } finally { $stream.Dispose() }
}
$workName = 'host-job-guard-build-' + [Guid]::NewGuid().ToString('N')
$work = Join-Path $stage $workName
$null = New-Item -ItemType Directory -Path $work
$first = Join-Path $work 'first.exe'
$second = Join-Path $work 'second.exe'
try {
  Compile-Guard $first
  Compile-Guard $second
  $sha = (Get-FileHash -LiteralPath $first -Algorithm SHA256).Hash
  if ($sha -ne (Get-FileHash -LiteralPath $second -Algorithm SHA256).Hash) {
    throw 'Windows host program guard builds are not deterministic.'
  }
  $target = Join-Path $stage 'host-job-guard.exe'
  [IO.File]::Copy($first, $target, $true)
  if ($sha -ne (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash) { throw 'Windows host program guard staging failed.' }
  Write-Output $sha.ToLowerInvariant()
} finally {
  foreach ($artifact in $first,$second) { if ([IO.File]::Exists($artifact)) { [IO.File]::Delete($artifact) } }
  if ([IO.Directory]::Exists($work)) { [IO.Directory]::Delete($work, $false) }
}
