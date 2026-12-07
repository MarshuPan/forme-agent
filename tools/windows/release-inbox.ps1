<#
.SYNOPSIS
    Reconcile a formal pipeline candidate with the installed Host release inbox.
.DESCRIPTION
    Writes a JSON observation to stdout. The default mode only checks the
    candidate, installed identity, trust and existing inbox. -Import permits
    publishing an absent, verified candidate. Existing files are preserved.
    StageSignedRelease and Upgrade are separate Owner operations.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Candidate,
    [Parameter(Mandatory)][ValidatePattern('^sha256:[0-9a-f]{64}$')][string]$ReleaseDigest,
    [switch]$Import
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot '..\..\packaging\windows\service-access.psm1') -DisableNameChecking

function Read-InboxJson([string]$Path, [int]$Limit) {
    Assert-ForMePath $Path
    $stream = [IO.File]::OpenRead($Path)
    try {
        if ($stream.Length -le 0 -or $stream.Length -gt $Limit) { throw 'JSON input exceeds its size bound' }
        $buffer = [byte[]]::new([int]$stream.Length)
        $offset = 0
        while ($offset -lt $buffer.Length) {
            $read = $stream.Read($buffer, $offset, $buffer.Length - $offset)
            if ($read -le 0) { throw 'JSON input ended early' }
            $offset += $read
        }
    } finally { $stream.Dispose() }
    return [Text.UTF8Encoding]::new($false,$true).GetString($buffer) | ConvertFrom-Json
}

function Get-InboxHash([string]$Path) {
    Assert-ForMePath $Path
    return 'sha256:' + (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Test-SafeInboxRelative([string]$Relative) {
    if ([string]::IsNullOrWhiteSpace($Relative) -or $Relative.Length -gt 512 -or
        $Relative.StartsWith('/') -or $Relative.StartsWith('\') -or
        $Relative -match '^[A-Za-z]:' -or $Relative -match '[\x00-\x1f<>:"|?*]') { return $false }
    foreach ($part in $Relative.Replace('\','/').Split('/')) {
        if ($part -in @('', '.', '..') -or $part.EndsWith('.') -or $part.EndsWith(' ') -or
            $part -match '^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)') { return $false }
    }
    return $true
}

function Get-InboxManifestFiles([string]$Root, [object]$Manifest) {
    if ($Manifest.schema_version -ne 1 -or $Manifest.target -cne 'windows_x86_64' -or
        [string]::IsNullOrWhiteSpace([string]$Manifest.release_id) -or @($Manifest.files).Count -lt 1) {
        throw 'Release manifest schema, target or file list is invalid'
    }
    $total = [long]0
    $rows = @(
        [pscustomobject]@{ relative='manifest.json'; source=(Join-Path $Root 'manifest.json'); size=$null; digest=$null },
        [pscustomobject]@{ relative='signature.ed25519'; source=(Join-Path $Root 'signature.ed25519'); size=64; digest=$null }
    )
    foreach ($entry in @($Manifest.files)) {
        $relative = [string]$entry.relative_path
        $digest = [string]$entry.digest
        $size = [long]$entry.size
        if (-not (Test-SafeInboxRelative $relative) -or $digest -notmatch '^sha256:[0-9a-f]{64}$' -or
            $size -lt 0 -or $size -gt 2GB) { throw 'Release manifest contains an invalid file entry' }
        $total += $size
        if ($total -gt 16GB) { throw 'Release exceeds the staging size bound' }
        $normalized = $relative.Replace('/','\')
        $rows += [pscustomobject]@{ relative=('content\' + $normalized); source=(Join-Path (Join-Path $Root 'content') $normalized); size=$size; digest=$digest }
    }
    return $rows
}

function Assert-InboxFile([object]$Row) {
    Assert-ForMePath $Row.source
    $item = Get-Item -LiteralPath $Row.source -Force -ErrorAction Stop
    if ($item.PSIsContainer -or ($null -ne $Row.size -and [long]$item.Length -ne [long]$Row.size)) {
        throw "Release file $($Row.relative) is missing or has the wrong size"
    }
    if ($null -ne $Row.digest -and (Get-InboxHash $Row.source) -cne [string]$Row.digest) {
        throw "Release file $($Row.relative) has the wrong digest"
    }
    if ($Row.relative -ceq 'signature.ed25519' -and [long]$item.Length -ne 64) {
        throw 'Release signature must be exactly 64 bytes'
    }
}

function Get-InboxCandidate([string]$Path, [string]$Digest, $Report) {
    $path = [IO.Path]::GetFullPath($Path)
    $receipt = Read-InboxJson $path 1MB
    if ([IO.Path]::GetFileName($path) -cne 'pipeline-receipt.json' -or
        $receipt.schema_version -ne 1 -or $receipt.product -cne 'forme' -or $receipt.profile -cne 'release' -or
        $receipt.target -cne 'windows-x86_64' -or $receipt.status -cne 'pass' -or
        $receipt.release_artifact_ready -isnot [bool] -or -not $receipt.release_artifact_ready -or
        $receipt.dirty_before -isnot [bool] -or $receipt.dirty_after -isnot [bool] -or
        $receipt.dirty_before -or $receipt.dirty_after -or $receipt.source_commit -cnotmatch '^[0-9a-f]{40,64}$' -or
        $receipt.source_commit_after -cne $receipt.source_commit) { throw 'A passing clean Windows release pipeline receipt is required' }
    $signed = @($receipt.artifacts | Where-Object kind -CEQ 'signed-release')
    if ($signed.Count -ne 1 -or $signed[0].path -cne 'signed-release') { throw 'Signed-release artifact binding is invalid' }
    $root = Join-Path ([IO.Path]::GetDirectoryName($path)) 'signed-release'
    $manifestPath = Join-Path $root 'manifest.json'
    if ((Get-InboxHash $manifestPath) -cne $Digest) { throw 'Candidate manifest digest differs from the requested release digest' }
    $manifest = Read-InboxJson $manifestPath 8MB
    $id = [string]$manifest.release_id
    if ($manifest.schema_version -ne 1 -or $manifest.target -cne 'windows_x86_64' -or
        $id -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' -or $id -cne $receipt.release_id -or
        $manifest.signature_ref -cnotmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$') {
        throw 'Release identity, signing key id or target differs from the pipeline'
    }
    foreach ($row in @(Get-InboxManifestFiles $root $manifest)) { Assert-InboxFile $row }
    $Report.source_commit = $receipt.source_commit
    $Report.pipeline_receipt_sha256 = Get-InboxHash $path
    $Report.release_id = $id
    $Report.trust_key_id = $manifest.signature_ref
    return @{root=$root; manifest=$manifest}
}

function Get-InboxInstallation($Report) {
    $program = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ForMe'
    $data = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ForMe'
    Assert-ForMeInstallRoots $program $data
    $config = Join-Path $data 'config'
    $hostState = Join-Path $data 'host-state'
    $installationFile = Join-Path $config 'installation.json'
    $hostFile = Join-Path $config 'host.json'
    $privateFile = New-ForMeSecurity $false
    Assert-ForMeSecurity $installationFile $privateFile
    Assert-ForMeSecurity $hostFile $privateFile
    Assert-ForMeSecurity $hostState (New-ForMeSecurity $true)
    $installation = Read-InboxJson $installationFile 256KB
    $hostConfig = Read-InboxJson $hostFile 64KB
    if ($installation.schema_version -ne 1 -or $installation.target -cne 'windows_x86_64' -or
        [string]::IsNullOrWhiteSpace($installation.install_id) -or $installation.install_id -cne $hostConfig.install_ref -or
        $hostConfig.product_target -cne $installation.target -or $hostConfig.installation_manifest_path -ine $installationFile -or
        $installation.paths.host_state -ine $hostState -or $installation.paths.releases -ine $program -or
        $installation.paths.config -ine $config) { throw 'Installation identity or fixed directory binding differs' }
    $Report.installation_id = $installation.install_id
    $trustProperty = $hostConfig.PSObject.Properties['release_staging_config_path']
    $trust = if ($null -ne $trustProperty) { $trustProperty.Value }
    # The fixed verifier was installed under Program Files by the installer.
    $verifier = Join-Path $program 'bin\forme-hostd.exe'
    Assert-ForMePath $verifier
    if (-not (Test-Path -LiteralPath $verifier -PathType Leaf)) { throw 'The installed Host verifier is missing' }
    return @{ root=(Join-Path $hostState 'release-inbox'); verifier=$verifier; trust=$trust }
}

function Assert-InboxTrust($Installation, $Report) {
    if ([string]::IsNullOrWhiteSpace($Installation.trust)) { throw 'Installed Host has no release staging trust configured' }
    Assert-ForMePath $Installation.trust
    if (-not (Test-Path -LiteralPath $Installation.trust -PathType Leaf)) { throw 'Installed release trust file is missing' }
    $trust = Read-InboxJson $Installation.trust 64KB
    if ($trust.schema_version -ne 1 -or $trust.install_ref -cne $Report.installation_id) { throw 'Release trust belongs to a different installation' }
    if ($Report.trust_key_id -cnotin @($trust.pinned_keys.PSObject.Properties.Name)) {
        throw 'Candidate signing key id is absent from installed release trust'
    }
}

function Assert-InboxSignature($Installation, [string]$Directory, [string]$Digest) {
    $verifier = $Installation.verifier
    # Native output may include paths on failure. Only return the verifier's
    # closed success projection or the operator-facing failure below.
    $output = @(& $verifier --verify-release $Directory --trust-config $Installation.trust --target windows_x86_64 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'Installed Host rejected the release signature or closed content' }
    $result = ($output -join ' ') | ConvertFrom-Json
    if ($result.schema_version -ne 1 -or $result.verification -cne 'signature_and_closed_content' -or
        $result.release_digest -cne $Digest) { throw 'Installed Host did not verify the requested release digest' }
}

function Get-InboxState([string]$Root, [string]$Id, $Report) {
    Assert-ForMePath $Root
    $target = Join-Path $Root $Id
    Assert-ForMePath $target
    if (Test-Path -LiteralPath $Root) {
        if (-not (Test-Path -LiteralPath $Root -PathType Container)) { throw 'Release inbox root is not a directory' }
        $Report.interrupted_entries = @(Get-ChildItem -LiteralPath $Root -Force | Where-Object {
            $_.Name -ne $Id -and $_.Name.IndexOf($Id,[StringComparison]::OrdinalIgnoreCase) -ge 0 -and
            ($_.Name.StartsWith('.') -or $_.Name -match '[.](tmp|partial|staging)$')
        } | ForEach-Object Name)
    }
    $Report.inbox_state = if (Test-Path -LiteralPath $target) { 'EXISTS_UNVERIFIED' } else { 'ABSENT' }
    if ($Report.interrupted_entries.Count) { throw 'An earlier inbox preparation exists for this release. Inspect its original files.' }
    return $target
}

function Copy-InboxFile([string]$Source, [string]$Target, [long]$Size) {
    Assert-ForMePath $Source
    Assert-ForMePath $Target
    $reader = [IO.File]::Open($Source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try {
        if ($reader.Length -ne $Size) { throw 'Candidate file size changed after verification' }
        $writer = [IO.File]::Open($Target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try { $reader.CopyTo($writer); $writer.Flush($true) } finally { $writer.Dispose() }
    } finally { $reader.Dispose() }
}

function Publish-InboxCandidate($Package, $Installation, [string]$Target, $Report) {
    $root = $Installation.root
    $security = New-ForMeSecurity $true
    if (-not (Test-Path -LiteralPath $root)) { New-ForMeProtectedDirectory $root $security }
    # Create the operation directory with the same closed ACL before payload.
    $stage = Join-Path $root ('.prepare-' + $Report.release_id)
    Assert-ForMePath $stage
    New-ForMeProtectedDirectory $stage $security
    $Report.inbox_state = 'PREPARING'
    foreach ($name in @('manifest.json','signature.ed25519')) {
        $src = Join-Path $Package.root $name
        $size = if ($name -ceq 'signature.ed25519') { 64 } else { (Get-Item -LiteralPath $src).Length }
        Copy-InboxFile $src (Join-Path $stage $name) $size
    }
    foreach ($entry in $Package.manifest.files) {
        $relative = 'content\' + $entry.relative_path.Replace('/','\')
        $dest = Join-Path $stage $relative
        Assert-ForMePath $dest
        if (-not $dest.StartsWith($stage + '\content\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Content path escapes preparation directory' }
        $null = [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
        Copy-InboxFile (Join-Path $Package.root $relative) $dest $entry.size
    }
    Assert-InboxSignature $Installation $stage $Report.release_digest
    [IO.Directory]::Move($stage,$Target)
    $Report.inbox_state = 'PUBLISHED_UNVERIFIED'
    Assert-InboxSignature $Installation $Target $Report.release_digest
    $Report.inbox_state = 'VERIFIED'
}

function Invoke-InboxPreparation([string]$Path, [string]$Digest, [bool]$DoImport) {
    $report = [ordered]@{
        schema_version=1; artifact_type='forme-release-inbox-import'; mode=$(if ($DoImport) { 'import' } else { 'check' })
        observed_at_utc=[DateTime]::UtcNow.ToString('o'); outcome='BLOCKED'; source_commit=$null
        pipeline_receipt_sha256=$null; release_id=$null; release_digest=$Digest; installation_id=$null
        trust_key_id=$null; inbox_state='UNOBSERVED'; interrupted_entries=@(); error=$null
        error_code=$null
    }
    try {
        $package = Get-InboxCandidate $Path $Digest $report
        $installation = Get-InboxInstallation $report
        $target = Get-InboxState $installation.root $report.release_id $report
        Assert-InboxTrust $installation $report
        Assert-InboxSignature $installation $package.root $Digest
        if ($report.inbox_state -eq 'EXISTS_UNVERIFIED') {
            $envelope = @(Get-ChildItem -LiteralPath $target -Force | ForEach-Object Name | Sort-Object)
            if (($envelope -join '|') -cne 'content|manifest.json|signature.ed25519') { throw 'Existing inbox envelope conflicts with the candidate' }
            Assert-InboxSignature $installation $target $Digest
            $report.inbox_state = 'VERIFIED'
            $report.outcome = 'ALREADY_PRESENT'
        } elseif ($DoImport) {
            $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
            if (-not ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
                throw 'The protected release inbox requires an administrator token'
            }
            Publish-InboxCandidate $package $installation $target $report
            $report.outcome = 'IMPORTED'
        } else { $report.outcome = 'READY' }
    } catch {
        $message = $_.Exception.Message
        $report.error_code = if ($message -match '(?i)access is denied|requested registry access') {
            'protected_read_denied'
        } elseif ($message -match '(?i)reparse|filesystem indirection') {
            'reparse_path'
        } elseif ($message -match '(?i)digest differs|wrong digest|release digest') {
            'digest_mismatch'
        } elseif ($message -match '(?i)trust') {
            'trust_invalid'
        } elseif ($message -match '(?i)pipeline|candidate|manifest|signed-release') {
            'candidate_invalid'
        } elseif ($message -match '(?i)already exists|target exists|earlier inbox preparation') {
            'inbox_conflict'
        } else { 'preflight_failed' }
        $report.error = $message
    }
    return [pscustomobject]$report
}

if ($MyInvocation.InvocationName -ne '.') {
    $result = Invoke-InboxPreparation $Candidate $ReleaseDigest ([bool]$Import)
    $result | ConvertTo-Json -Depth 4 -Compress
    if ($result.outcome -eq 'BLOCKED') { exit 1 }
}
