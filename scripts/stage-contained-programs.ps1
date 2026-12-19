param([Parameter(Mandatory)][string]$SdkArchive)

$ErrorActionPreference = 'Stop'
if ($PSVersionTable.PSEdition -ne 'Core' -or -not $IsWindows -or -not [Environment]::Is64BitProcess) {
  throw 'Use the qualified PowerShell x64 compiler host.'
}
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$src = Join-Path $root 'native/windows-contained-program'
$receipt = Join-Path $src 'guard-provenance.json'
$pin = Get-Content -Raw -LiteralPath $receipt | ConvertFrom-Json
$compiler = (Join-Path $PSHOME 'Microsoft.CodeAnalysis.dll'), (Join-Path $PSHOME 'Microsoft.CodeAnalysis.CSharp.dll')
$reference = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/mscorlib.dll'
$source = Join-Path $src 'pin-handles.cs'
function AssertHash([string]$File, [string]$Hash, [string]$Algorithm = 'SHA256') {
  if ((Get-FileHash -LiteralPath $File -Algorithm $Algorithm).Hash -ne $Hash) {
    throw "Pinned input mismatch: $(Split-Path $File -Leaf)"
  }
}
foreach ($p in @($source, $compiler[0], $compiler[1], $reference)) {
  $expected = $pin.inputs | Where-Object { $_.file -eq (Split-Path $p -Leaf) }
  if (@($expected).Count -ne 1) { throw 'Expected exactly one pinned build input.' }
  AssertHash $p $expected.sha256
}
foreach ($c in $compiler) { [void][Reflection.Assembly]::LoadFrom($c) }
$tree = [Microsoft.CodeAnalysis.CSharp.CSharpSyntaxTree]::ParseText(
  [IO.File]::ReadAllText($source), [Microsoft.CodeAnalysis.CSharp.CSharpParseOptions]::Default,
  'PinHandles.cs', [Text.UTF8Encoding]::new($false), [Threading.CancellationToken]::None
)
$trees = [Microsoft.CodeAnalysis.SyntaxTree[]]@($tree)
$refs = [Microsoft.CodeAnalysis.MetadataReference[]]@([Microsoft.CodeAnalysis.MetadataReference]::CreateFromFile($reference))
$options = ([Microsoft.CodeAnalysis.CSharp.CSharpCompilationOptions]::new([Microsoft.CodeAnalysis.OutputKind]::ConsoleApplication)).
  WithOptimizationLevel([Microsoft.CodeAnalysis.OptimizationLevel]::Release).
  WithDeterministic($true).WithPlatform([Microsoft.CodeAnalysis.Platform]::X64)
function Compile-Guard([string]$File) {
  $compile = [Microsoft.CodeAnalysis.CSharp.CSharpCompilation]::Create('EvePinHandles', $trees, $refs, $options)
  $stream = [IO.File]::Open($File, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
  try {
    $result = $compile.Emit($stream)
    if (!$result.Success) { throw (($result.Diagnostics | Out-String).Trim()) }
  } finally { $stream.Dispose() }
  AssertHash $File $pin.guardSha256
}

$archive = (Resolve-Path -LiteralPath $SdkArchive).Path
AssertHash $archive '13C2502967F70F913CDA5BEB345E94882C91E4D0E32BB8D73A8920EF365658698384B4C7649D4AEBB5EBED72A0A5F5A298A127F365090CF3C7A9C6B6596CD0D9' 'SHA512'
$work = Join-Path $root ('build/contained-programs-qualification-' + [Guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $work
$guard = Join-Path $work 'pin-handles.exe'
Compile-Guard $guard
Compile-Guard (Join-Path $work 'pin-handles.second.exe')
$members = @('package/LICENSE.md','package/bin/x64/wxc-exec.exe',
  'package/bin/x64/_manifest/spdx_2.2/manifest.spdx.json','package/bin/x64/_manifest/spdx_2.2/manifest.cat',
  'package/bin/x64/_manifest/spdx_3.0/manifest.spdx.json')
& (Join-Path $env:SystemRoot 'System32/tar.exe') -xf $archive -C $work @members
if ($LASTEXITCODE) { throw 'Verified MXC archive extraction failed.' }
$package = Join-Path $work 'package'
$binary = Join-Path $package 'bin/x64/wxc-exec.exe'
AssertHash $binary '99D697F3A29B16432ED6E53B339302ACB554CF7750526A9815416E4311BC1BB5'
$sig = Get-AuthenticodeSignature -LiteralPath $binary
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notlike '*Microsoft Corporation*') {
  throw 'Microsoft launcher has no valid expected signature.'
}
$stage = Join-Path $root 'build/contained-programs/x64'
$null = New-Item -ItemType Directory -Force -Path $stage
Copy-Item -LiteralPath $guard,$binary,$receipt -Destination $stage
Copy-Item -LiteralPath (Join-Path $package 'LICENSE.md') -Destination (Join-Path $stage 'LICENSE.mxc.md')
Copy-Item -LiteralPath (Join-Path $package 'bin/x64/_manifest/spdx_2.2/manifest.spdx.json') -Destination (Join-Path $stage 'mxc-spdx-2.2.json')
Copy-Item -LiteralPath (Join-Path $package 'bin/x64/_manifest/spdx_2.2/manifest.cat') -Destination (Join-Path $stage 'mxc-spdx-2.2.cat')
Copy-Item -LiteralPath (Join-Path $package 'bin/x64/_manifest/spdx_3.0/manifest.spdx.json') -Destination (Join-Path $stage 'mxc-spdx-3.0.json')
Write-Output 'Contained programs: two deterministic guard builds, pinned Microsoft launcher and notices verified.'
