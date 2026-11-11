# C20+ manual, one-shot request export for comparing authorized Eve -debug installations.
# The gateway ignores this marker in dev/shipping builds regardless of its contents.
# This script never reads or prints token.json, and never sends anything to a server.
[CmdletBinding(DefaultParameterSetName = 'Status')]
param(
    [Parameter(Mandatory = $true, ParameterSetName = 'Arm')][switch]$Arm,
    [Parameter(Mandatory = $true, ParameterSetName = 'Copy')][switch]$Copy,
    [Parameter(Mandatory = $true, ParameterSetName = 'Inspect')][switch]$Inspect,
    [Parameter(ParameterSetName = 'Status')][switch]$Status,
    [Parameter(ParameterSetName = 'Copy')][Parameter(ParameterSetName = 'Inspect')][Parameter(ParameterSetName = 'Status')]
    [ValidatePattern('^[a-f0-9]{12}$')][string]$CaptureId
)

$ErrorActionPreference = 'Stop'
$directory = Join-Path $env:APPDATA 'ParadigmEve\copilot-gateway\session\diagnostics'
$marker = Join-Path $directory 'capture-next-request.json'

if ($Arm) {
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    $payload = @{ schema = 'eve.copilot-request-capture-arm/1'; created_at_utc = [DateTime]::UtcNow.ToString('o') } | ConvertTo-Json -Compress
    [IO.File]::WriteAllText($marker, $payload, (New-Object System.Text.UTF8Encoding($false)))
    Write-Output 'COPILOT DEBUG REQUEST CAPTURE ARMED for 10 minutes and one upstream chat request.'
    Write-Output 'Only a -debug Eve build can honor this marker. Dev/shipping builds cannot write a capture.'
    Write-Output 'Send exactly one new Copilot request from Eve on THIS computer; then run this script with -Inspect or -Copy.'
    Write-Output 'The capture includes the complete Eve prompt and tool instructions. URL credentials are redacted; inspect for sensitive text before sharing.'
    return
}

$files = @(Get-ChildItem -LiteralPath $directory -File -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^request-[a-f0-9]{12}\.json$' } | Sort-Object LastWriteTimeUtc -Descending)
if ($CaptureId) { $files = @($files | Where-Object { $_.Name -eq "request-$CaptureId.json" }) }
if ($files.Count -eq 0) {
    Write-Output 'NO CAPTURE FOUND. Run -Arm, send a new Copilot request in Eve, then use -Inspect or -Copy.'
    return
}

$path = $files[0].FullName
$body = [IO.File]::ReadAllText($path)
$document = $body | ConvertFrom-Json
if ($document.schema -ne 'eve.copilot-request-capture/1') { throw 'Unexpected capture schema; refusing to copy.' }
Write-Output "Capture: $path"
Write-Output "Diagnostic ID: $($document.diagnostic_id); captured UTC: $($document.captured_at_utc); bytes: $([Text.Encoding]::UTF8.GetByteCount($body))"
Write-Output 'The capture contains the full prompt. Check it before pasting into any chat. It includes no raw gateway URL access token or account identifiers.'

if ($Inspect) {
    Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $path + '"')
} elseif ($Copy) {
    Set-Clipboard -Value $body
    Write-Output 'COPIED_TO_CLIPBOARD. Paste into the intended Microsoft Copilot conversation only after reviewing the contents.'
}
