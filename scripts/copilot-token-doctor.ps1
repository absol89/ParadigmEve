# Offline, read-only diagnosis for Eve's private Copilot gateway token cache.
# Windows PowerShell 5.1 compatible. No network, login, refresh, mutation or
# disclosure of token values, cookie data, account identifiers or claim text.
# This is not signature validation and cannot prove Microsoft will accept a chat.
param(
  [string]$TokenPath = (Join-Path $env:APPDATA 'ParadigmEve\copilot-gateway\session\token.json'),
  [switch]$Json,
  [switch]$SelfTest
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-Field([object]$Item, [string]$Name) {
  if ($null -eq $Item) { return $null }
  $property = $Item.PSObject.Properties[$Name]
  if ($null -eq $property) { return $null }
  return $property.Value
}

function Has-Value([object]$Value) {
  return ($null -ne $Value -and -not [string]::IsNullOrWhiteSpace([string]$Value))
}

function Get-Number([object]$Value) {
  if ($null -eq $Value -or $Value -is [bool]) { return $null }
  $number = 0.0
  if ([double]::TryParse([string]$Value, [Globalization.NumberStyles]::Float,
      [Globalization.CultureInfo]::InvariantCulture, [ref]$number) -and
      -not [double]::IsNaN($number) -and -not [double]::IsInfinity($number)) {
    return $number
  }
  return $null
}

function Get-SafeHash([object]$Value) {
  if (-not (Has-Value $Value)) { return $null }
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $digest = $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes([string]$Value))
    return 'sha256:' + ([BitConverter]::ToString($digest).Replace('-', '').ToLowerInvariant().Substring(0, 16))
  } finally {
    $sha.Dispose()
  }
}

function Decode-JwtPart([string]$Part) {
  if ($Part.Length -gt 131072 -or $Part -notmatch '^[A-Za-z0-9_-]+$') { return $null }
  $text = $Part.Replace('-', '+').Replace('_', '/')
  switch ($text.Length % 4) {
    0 { break }
    2 { $text += '==' }
    3 { $text += '=' }
    default { return $null }
  }
  try {
    return ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($text)) | ConvertFrom-Json -ErrorAction Stop)
  } catch {
    return $null
  }
}

function Add-Finding([object]$Items, [string]$Severity, [string]$Code, [string]$Text) {
  $Items.Add([pscustomobject][ordered]@{
    severity = $Severity
    code = $Code
    explanation = $Text
  })
}

function Inspect-CopilotSnapshot([object]$Cache, [double]$Now, [bool]$FilePresent) {
  $findings = New-Object 'System.Collections.Generic.List[object]'
  $access = Get-Field $Cache 'access_token'
  $refresh = Get-Field $Cache 'refresh_token'
  $savedOid = Get-Field $Cache 'oid'
  $savedTenant = Get-Field $Cache 'tenant'
  $expires = Get-Number (Get-Field $Cache 'expires_at')
  $saved = Get-Number (Get-Field $Cache 'saved_at')
  $meta = [ordered]@{
    file_present = $FilePresent
    access_token_present = (Has-Value $access)
    refresh_token_present = (Has-Value $refresh)
    cached_oid_present = (Has-Value $savedOid)
    cached_tenant_present = (Has-Value $savedTenant)
    cached_account_kind = 'unknown'
    cache_seconds_remaining = $null
    cache_age_seconds = $null
    access_token_format = 'absent'
    jwt_payload_readable = $false
    jwt_seconds_remaining = $null
    jwt_not_before_seconds = $null
    jwt_audience_kind = 'unknown'
    jwt_audience_hash = $null
    jwt_client_app_hash = $null
    jwt_scope_count = $null
    jwt_roles_present = 'unknown'
    jwt_tenant_matches_cache = 'not_comparable'
    jwt_oid_matches_cache = 'not_comparable'
    jwt_device_binding_claim_present = 'unknown'
  }
  if (-not $FilePresent) {
    Add-Finding $findings 'error' 'TOKEN_FILE_MISSING' 'The gateway token cache file is absent. Sign in using Eve if needed.'
  }
  if (-not (Has-Value $access)) {
    Add-Finding $findings 'error' 'ACCESS_TOKEN_MISSING' 'No access token is cached.'
  }
  if (-not (Has-Value $refresh)) {
    Add-Finding $findings 'warning' 'REFRESH_TOKEN_MISSING' 'Silent token renewal may be unavailable; interactive sign-in may be needed later.'
  }
  if (-not (Has-Value $savedOid)) {
    Add-Finding $findings 'error' 'ACCOUNT_OID_MISSING' 'The gateway lacks the user ID needed for its organizational chat route.'
  }
  if (-not (Has-Value $savedTenant)) {
    Add-Finding $findings 'error' 'TENANT_MISSING' 'The gateway lacks a tenant for the organizational chat route.'
  } elseif ([string]$savedTenant -eq '84df9e7f-e9f6-40af-b435-aaaaaaaaaaaa') {
    $meta.cached_account_kind = 'consumer'
  } else {
    $meta.cached_account_kind = 'organization'
  }
  if ($null -eq $expires) {
    Add-Finding $findings 'warning' 'CACHE_EXPIRY_UNKNOWN' 'The token cache has no numeric expires_at timestamp.'
  } else {
    $meta.cache_seconds_remaining = [int64][Math]::Round($expires - $Now)
    if ($expires -lt $Now - 300) {
      Add-Finding $findings 'error' 'CACHE_EXPIRED' 'The cached access-token expiry is more than five minutes in the past.'
    } elseif ($expires -le $Now + 300) {
      Add-Finding $findings 'warning' 'CACHE_NEAR_EXPIRY' 'The cached access token has less than five minutes remaining, allowing for clock skew.'
    }
  }
  if ($null -ne $saved) {
    $meta.cache_age_seconds = [int64][Math]::Round($Now - $saved)
    if ($saved -gt $Now + 300) {
      Add-Finding $findings 'warning' 'CACHE_SAVED_IN_FUTURE' 'The cached timestamp is in the future; check Windows clock synchronization.'
    }
    if ($null -ne $expires -and $expires -lt $saved) {
      Add-Finding $findings 'error' 'CACHE_LIFETIME_INVERTED' 'The cached expiration precedes the saved timestamp.'
    }
  }

  if (Has-Value $access) {
    $parts = ([string]$access).Split('.')
    if ($parts.Length -eq 5) {
      $meta.access_token_format = 'encrypted_or_five_part'
      Add-Finding $findings 'note' 'JWT_CLAIMS_NOT_VISIBLE' 'A five-part access token is likely encrypted; its claims and device-binding status cannot be inspected offline.'
    } elseif ($parts.Length -ne 3) {
      $meta.access_token_format = 'opaque_or_unrecognized'
      Add-Finding $findings 'note' 'JWT_CLAIMS_NOT_VISIBLE' 'The access token is opaque or non-JWT; its claims and device-binding status cannot be inspected offline.'
    } else {
      $meta.access_token_format = 'jwt_like'
      $header = Decode-JwtPart $parts[0]
      $claims = Decode-JwtPart $parts[1]
      if ($null -eq $header -or $null -eq $claims) {
        Add-Finding $findings 'warning' 'JWT_UNREADABLE' 'The JWT-like token could not be decoded locally; this alone does not prove it is invalid.'
      } else {
        $meta.jwt_payload_readable = $true
        if ((Get-Field $header 'alg') -eq 'none') {
          Add-Finding $findings 'error' 'JWT_UNSIGNED' 'The JWT-like header advertises no signature.'
        }
        $jwtExpiry = Get-Number (Get-Field $claims 'exp')
        if ($null -ne $jwtExpiry) {
          $meta.jwt_seconds_remaining = [int64][Math]::Round($jwtExpiry - $Now)
          if ($jwtExpiry -lt $Now - 300) {
            Add-Finding $findings 'error' 'JWT_EXPIRED' 'The embedded JWT expiration is more than five minutes in the past.'
          } elseif ($jwtExpiry -le $Now + 300) {
            Add-Finding $findings 'warning' 'JWT_NEAR_EXPIRY' 'The embedded JWT expires within five minutes.'
          }
          if ($null -ne $expires -and [Math]::Abs($expires - $jwtExpiry) -gt 600) {
            Add-Finding $findings 'warning' 'EXPIRY_METADATA_DISAGREES' 'The cached expires_at and JWT exp differ by more than ten minutes.'
          }
        } else {
          Add-Finding $findings 'note' 'JWT_EXP_NOT_READABLE' 'No numeric JWT exp claim was found; the cache timestamp is the only local expiry signal.'
        }
        $nbf = Get-Number (Get-Field $claims 'nbf')
        if ($null -ne $nbf) {
          $meta.jwt_not_before_seconds = [int64][Math]::Round($nbf - $Now)
          if ($nbf -gt $Now + 300) {
            Add-Finding $findings 'error' 'JWT_NOT_YET_VALID' 'The token has a not-before timestamp more than five minutes in the future.'
          }
        }
        $iat = Get-Number (Get-Field $claims 'iat')
        if ($null -ne $iat -and $iat -gt $Now + 300) {
          Add-Finding $findings 'warning' 'JWT_ISSUED_IN_FUTURE' 'The token issue time is more than five minutes ahead; check Windows clock.'
        }
        $aud = Get-Field $claims 'aud'
        if ($aud -is [string]) {
          $meta.jwt_audience_hash = Get-SafeHash $aud
          if ($aud -match 'substrate\.office\.com') {
            $meta.jwt_audience_kind = 'substrate'
          } elseif ($aud -match '^https?://') {
            $meta.jwt_audience_kind = 'other_uri'
            Add-Finding $findings 'warning' 'AUDIENCE_NEEDS_REVIEW' 'The JWT audience is another URI, not an obvious Copilot substrate URI; an API-specific audience may still be valid.'
          } elseif ($aud -match '^[0-9a-fA-F-]{36}$') {
            $meta.jwt_audience_kind = 'guid'
          } else {
            $meta.jwt_audience_kind = 'other'
          }
        }
        $clientApp = Get-Field $claims 'azp'
        if (-not (Has-Value $clientApp)) { $clientApp = Get-Field $claims 'appid' }
        $meta.jwt_client_app_hash = Get-SafeHash $clientApp
        $scope = Get-Field $claims 'scp'
        if ($scope -is [string]) {
          $scopeNames = @($scope.Split(' ') | Where-Object { $_ })
          $meta.jwt_scope_count = $scopeNames.Count
        }
        $meta.jwt_roles_present = if ($null -ne (Get-Field $claims 'roles')) { 'yes' } else { 'no' }
        $meta.jwt_device_binding_claim_present = if (
          $null -ne (Get-Field $claims 'cnf') -or
          $null -ne (Get-Field $claims 'deviceid') -or
          $null -ne (Get-Field $claims 'xms_deviceid')
        ) { 'yes' } else { 'no' }
        $claimOid = Get-Field $claims 'oid'
        if ((Has-Value $savedOid) -and (Has-Value $claimOid)) {
          if ([string]$savedOid -ieq [string]$claimOid) {
            $meta.jwt_oid_matches_cache = 'yes'
          } else {
            $meta.jwt_oid_matches_cache = 'no'
            Add-Finding $findings 'error' 'ACCOUNT_ID_MISMATCH' 'The JWT oid does not match the gateway cached oid.'
          }
        }
        $claimTenant = Get-Field $claims 'tid'
        if (([string]$savedTenant) -match '^[0-9a-fA-F-]{36}$' -and (Has-Value $claimTenant)) {
          if ([string]$savedTenant -ieq [string]$claimTenant) {
            $meta.jwt_tenant_matches_cache = 'yes'
          } else {
            $meta.jwt_tenant_matches_cache = 'no'
            Add-Finding $findings 'error' 'TENANT_ID_MISMATCH' 'The JWT tid differs from the gateway cached tenant GUID.'
          }
        }
      }
    }
  }

  $errors = @($findings | Where-Object { $_.severity -eq 'error' })
  $warnings = @($findings | Where-Object { $_.severity -eq 'warning' })
  $status = if ($errors.Count) { 'LOCAL_PROBLEM_FOUND' } elseif ($warnings.Count) {
    'NEEDS_REVIEW'
  } else { 'NO_OBVIOUS_OFFLINE_FAULT' }
  return [pscustomobject][ordered]@{
    schema = 'eve.copilot-token-doctor/1'
    status = $status
    checked_at_utc = [DateTimeOffset]::UtcNow.ToString('o')
    metadata = [pscustomobject]$meta
    findings = @($findings.ToArray())
    limitations = 'Offline inspection only. It cannot verify signatures, refresh-token revocation, enterprise conditional access or why Microsoft returned InvalidRequest. No raw token or account claims are printed.'
  }
}

if ($SelfTest) {
  $example = [pscustomobject]@{
    access_token = 'TEST_ONLY_NOT_A_REAL_TOKEN'
    refresh_token = 'TEST_ONLY_REFRESH'
    oid = 'test-oid'
    tenant = 'test-tenant'
    saved_at = 1
    expires_at = 2
  }
  $report = Inspect-CopilotSnapshot $example 100000 $true
  if ($report.status -ne 'LOCAL_PROBLEM_FOUND' -or
      'CACHE_EXPIRED' -notin @($report.findings | ForEach-Object { $_.code })) {
    throw 'Token-doctor self-test failed.'
  }
  $serialized = $report | ConvertTo-Json -Depth 8 -Compress
  if ($serialized.Contains('TEST_ONLY')) { throw 'Token-doctor self-test detected secret disclosure.' }
  $headerPart = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"alg":"RS256"}')).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  $claimsPart = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes('{"exp":101000,"nbf":99000,"iat":99000,"oid":"test-oid","tid":"test-tenant","aud":"https://substrate.office.com/sydney/v2","azp":"test-client","scp":"read write","cnf":{"jwk":"TEST_ONLY"}}')).TrimEnd('=').Replace('+', '-').Replace('/', '_')
  $example.access_token = $headerPart + '.' + $claimsPart + '.TEST_ONLY_SIGNATURE'
  $example.saved_at = 99000
  $example.expires_at = 101000
  $good = Inspect-CopilotSnapshot $example 100000 $true
  if ($good.status -ne 'NO_OBVIOUS_OFFLINE_FAULT' -or
      $good.metadata.jwt_oid_matches_cache -ne 'yes' -or
      $good.metadata.jwt_tenant_matches_cache -ne 'not_comparable' -or
      $good.metadata.jwt_audience_kind -ne 'substrate' -or
      $good.metadata.jwt_device_binding_claim_present -ne 'yes' -or
      $good.metadata.jwt_scope_count -ne 2) {
    throw 'Token-doctor self-test failed to inspect a synthetic JWT.'
  }
  if (($good | ConvertTo-Json -Depth 8 -Compress).Contains('TEST_ONLY')) {
    throw 'Token-doctor self-test disclosed a synthetic JWT field.'
  }
  $example.access_token = 'a.b.c.d.e'
  $encrypted = Inspect-CopilotSnapshot $example 100000 $true
  if ($encrypted.metadata.jwt_device_binding_claim_present -ne 'unknown' -or
      'JWT_CLAIMS_NOT_VISIBLE' -notin @($encrypted.findings | ForEach-Object { $_.code })) {
    throw 'Token-doctor self-test incorrectly treated encrypted claims as absent.'
  }
  Write-Output 'SELF_TEST_OK: expiry, JWT claims, route metadata and redaction checks passed.'
  return
}

$now = [double][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
$cache = $null
$filePresent = Test-Path -LiteralPath $TokenPath -PathType Leaf
$fileIssue = $null
if ($filePresent) {
  try {
    $file = Get-Item -LiteralPath $TokenPath -ErrorAction Stop
    if ($file.Length -gt 1048576) {
      $fileIssue = 'TOKEN_FILE_TOO_LARGE'
    } else {
      $cache = Get-Content -LiteralPath $TokenPath -Raw -Encoding UTF8 -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
      if ($null -eq $cache -or $cache -isnot [pscustomobject]) { $fileIssue = 'TOKEN_FILE_NOT_OBJECT' }
    }
  } catch {
    # Do not print exception messages: a JSON parser can include secret source text.
    $fileIssue = 'TOKEN_FILE_UNREADABLE'
  }
}
$report = Inspect-CopilotSnapshot $cache $now $filePresent
if ($fileIssue) {
  $report.findings = @([pscustomobject][ordered]@{
    severity = 'error'
    code = $fileIssue
    explanation = 'The cache file was not safely readable as a JSON object.'
  }) + @($report.findings)
  $report.status = 'LOCAL_PROBLEM_FOUND'
}
if ($Json) {
  $report | ConvertTo-Json -Depth 8
} else {
  Write-Output ('COPILOT TOKEN DOCTOR: ' + $report.status)
  Write-Output ('Access present: ' + $report.metadata.access_token_present + '; refresh present: ' + $report.metadata.refresh_token_present)
  Write-Output ('Cached route: ' + $report.metadata.cached_account_kind + '; access token format: ' + $report.metadata.access_token_format)
  Write-Output ('Cache seconds remaining: ' + $report.metadata.cache_seconds_remaining + '; JWT seconds remaining: ' + $report.metadata.jwt_seconds_remaining)
  Write-Output ('JWT audience kind: ' + $report.metadata.jwt_audience_kind + '; audience fingerprint: ' + $report.metadata.jwt_audience_hash)
  Write-Output ('JWT client app fingerprint: ' + $report.metadata.jwt_client_app_hash)
  Write-Output ('Cached oid/JWT oid match: ' + $report.metadata.jwt_oid_matches_cache + '; cached tenant/JWT tenant match: ' + $report.metadata.jwt_tenant_matches_cache)
  Write-Output ('JWT device binding claim present: ' + $report.metadata.jwt_device_binding_claim_present)
  foreach ($finding in $report.findings) {
    Write-Output ('[' + $finding.severity.ToUpperInvariant() + '] ' + $finding.code + ': ' + $finding.explanation)
  }
  Write-Output $report.limitations
}
