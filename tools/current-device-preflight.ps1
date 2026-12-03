<#
.SYNOPSIS
    Capture a read-only Windows product preflight for the current device.

.DESCRIPTION
    This command observes a candidate receipt and the installed Windows
    appliance. It never invokes the installer, changes a service, writes a
    product directory, or reads credential bodies. Protected installation
    fields are reported as UNVERIFIABLE when the current token cannot read
    them.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Candidate,
    [Parameter(Mandatory)][string]$Out
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-Sha256 {
    param([Parameter(Mandatory)][string]$Path)
    return 'sha256:' + (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Read-JsonFile {
    param([Parameter(Mandatory)][string]$Path)
    Assert-ForMePath $Path
    return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Get-AdminState {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-RootObservation {
    param([Parameter(Mandatory)][string]$Path)
    $row = [ordered]@{ path = $Path; exists = $null; state = 'UNVERIFIABLE' }
    try {
        Assert-ForMePath $Path
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        $row.exists = $true
        if (-not $item.PSIsContainer) {
            $row.state = 'UNEXPECTED_FILE'
            return [pscustomobject]$row
        }
        $row.empty = (@(Get-ChildItem -LiteralPath $Path -Force -ErrorAction Stop | Select-Object -First 1).Count -eq 0)
        if ($row.empty) {
            Assert-ForMeSecurity $Path (New-ForMeSecurity -Directory $true)
            $row.state = 'EMPTY_ACL_VERIFIED'
        } else {
            $row.state = 'NONEMPTY'
        }
    } catch {
        if ($_.Exception -is [System.Management.Automation.ItemNotFoundException] -and $null -eq $row.exists) {
            $row.exists = $false
            $row.state = 'MISSING'
        } else {
            $row.reason = 'Fixed root contents or required ACL could not be verified'
        }
    }
    return [pscustomobject]$row
}

function Get-ServiceImageObservation {
    param(
        [Parameter(Mandatory)][object]$Service,
        [Parameter(Mandatory)][string]$Root
    )
    $row = [ordered]@{ status = 'UNVERIFIABLE' }
    $raw = [string]$Service.PathName
    if ([string]::IsNullOrWhiteSpace($raw)) {
        $row.reason = 'SCM image path is unavailable'
        return [pscustomobject]$row
    }
    $command = $raw.Trim()
    if ($command.StartsWith('"')) {
        $end = $command.IndexOf('"', 1)
        if ($end -gt 1) { $command = $command.Substring(1, $end - 1) }
    } else {
        $command = ($command -split '\s+', 2)[0]
    }
    $expanded = [Environment]::ExpandEnvironmentVariables($command)
    $normalizedRoot = $Root.TrimEnd('\')
    if ($expanded.StartsWith($normalizedRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
        $row.status = 'OBSERVED'
        $row.relative_path = $expanded.Substring($normalizedRoot.Length + 1).Replace('\', '/')
    } else {
        $row.status = 'UNVERIFIABLE'
        $row.reason = 'SCM image is outside the fixed product root'
    }
    return [pscustomobject]$row
}

function Get-ServiceObservations {
    param([Parameter(Mandatory)][string]$Root)
    $names = @('forme-host', 'forme-web', 'forme-brain', 'forme-release-updater')
    $rows = @()
    foreach ($name in $names) {
        try {
            $service = Get-CimInstance Win32_Service -Filter ("Name='{0}'" -f $name) -ErrorAction Stop
        } catch {
            $rows += [pscustomobject]@{ name = $name; registered = $null; state = 'UNVERIFIABLE' }
            continue
        }
        if ($null -eq $service) {
            $rows += [pscustomobject][ordered]@{ name = $name; registered = $false; state = 'MISSING' }
            continue
        }
        $rows += [pscustomobject][ordered]@{
            name = $name
            registered = $true
            state = [string]$service.State
            start_mode = [string]$service.StartMode
            pid = [int]$service.ProcessId
            image = Get-ServiceImageObservation $service $Root
        }
    }
    return $rows
}

function Get-ListeningPorts {
    param([Parameter(Mandatory)][int[]]$Ports)
    try {
        $endpoints = @(Get-NetTCPConnection -State Listen -ErrorAction Stop)
        $status = 'OBSERVED'
    } catch {
        $endpoints = @()
        $status = 'UNVERIFIABLE'
    }
    $rows = @()
    foreach ($port in $Ports) {
        $listeners = @($endpoints | Where-Object LocalPort -eq $port | ForEach-Object {
            [pscustomobject]@{ address = [string]$_.LocalAddress; pid = [int]$_.OwningProcess }
        })
        $rows += [pscustomobject][ordered]@{ port = $port; status = $status; listeners = $listeners }
    }
    return $rows
}

function Get-UrlObservation {
    param([Parameter(Mandatory)][string]$Url)
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -MaximumRedirection 0 -TimeoutSec 5 -ErrorAction Stop
        return [pscustomobject][ordered]@{ url = $Url; status_code = [int]$response.StatusCode }
    } catch {
        return [pscustomobject][ordered]@{ url = $Url; status = 'UNVERIFIABLE'; reason = 'Product URL did not return a readable response' }
    }
}

function Get-ManifestObservation {
    param([Parameter(Mandatory)][string]$Root)
    $path = Join-Path $Root 'config\installation.json'
    $row = [ordered]@{ status = 'UNVERIFIABLE'; source = 'config/installation.json' }
    try {
        $manifest = Read-JsonFile $path
        if ($manifest.schema_version -ne 1 -or [string]::IsNullOrWhiteSpace([string]$manifest.install_id)) {
            $row.reason = 'protected manifest is present but invalid'
        } else {
            $row.status = 'OBSERVED'
            $row.installation_id = [string]$manifest.install_id
            if ($manifest.PSObject.Properties.Name -contains 'active_release') {
                $row.active_release = [string]$manifest.active_release
            }
        }
    } catch {
        $row.reason = 'protected manifest unavailable or invalid'
    }
    return [pscustomobject]$row
}

function Get-FirstInstallPrecondition {
    param($Roots, $Services, $PortAvailable, [bool]$Administrator)
    if (@($Services | Where-Object registered -eq $true).Count -or
        @($Roots | Where-Object state -in @('NONEMPTY', 'UNEXPECTED_FILE')).Count) {
        return 'BLOCKED_EXISTING_FIXED_INSTALLATION'
    }
    if ($PortAvailable -eq $false) { return 'BLOCKED_PRODUCT_PORT_UNAVAILABLE' }
    if ($null -eq $PortAvailable -or @($Services | Where-Object { $null -eq $_.registered }).Count -or
        @($Roots | Where-Object state -notin @('MISSING', 'EMPTY_ACL_VERIFIED')).Count) {
        return 'UNVERIFIABLE'
    }
    if (-not $Administrator) { return 'BLOCKED_ADMIN_REQUIRED' }
    return 'READY'
}

function Assert-EvidenceOutput {
    param([string]$Path, [string[]]$ProtectedRoots)
    foreach ($root in $ProtectedRoots) {
        if ($Path -ieq $root -or $Path.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Evidence output is within a protected root'
        }
    }
    if ($Path -match '~[0-9]' -or $Path -notmatch '^[a-zA-Z]:\\') {
        throw 'Use a local evidence path with its full directory names'
    }
    Assert-ForMePath $Path
    if (Test-Path -LiteralPath $Path -ErrorAction Stop) { throw 'Evidence output already exists' }
}

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'Current-device preflight requires Windows'
}

Import-Module (Join-Path $PSScriptRoot '..\packaging\windows\service-access.psm1') -DisableNameChecking
$ProgramRoot = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ForMe'
$DataRoot = Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ForMe'
$ProductUrl = 'http://127.0.0.1:18765/'
$candidatePath = [IO.Path]::GetFullPath($Candidate)
$candidateDirectory = Split-Path -Parent $candidatePath
$outPath = [IO.Path]::GetFullPath($Out)
$protectedRoots = @($ProgramRoot, $DataRoot, $candidateDirectory)
Assert-EvidenceOutput $outPath $protectedRoots
$candidateReceipt = Read-JsonFile $candidatePath
$installerArtifact = @($candidateReceipt.artifacts | Where-Object kind -eq 'authenticode-installer')
$installerPath = $null
$installerHash = $null
$contentSigningReceipt = $null
$nativeSigningReceipt = $null
if ($installerArtifact.Count) {
    if ($installerArtifact.Count -ne 1 -or $installerArtifact[0].path -cnotmatch '^windows/[A-Za-z0-9][A-Za-z0-9._-]*\.exe$') {
        throw 'Expected one installer filename inside the candidate windows directory'
    }
    $installerPath = [IO.Path]::GetFullPath((Join-Path $candidateDirectory $installerArtifact[0].path))
    Assert-ForMePath $installerPath
    $installerHash = Get-Sha256 $installerPath
    $nativeSigningReceipt = Read-JsonFile "$installerPath.signing-receipt.json"
    if ($nativeSigningReceipt.signed_package.sha256 -cne $installerHash) {
        throw 'Installer digest differs from its signing receipt'
    }
}
$contentSigningReceiptPath = Join-Path $candidateDirectory 'signed-release\signing-receipt.json'
if (Test-Path -LiteralPath $contentSigningReceiptPath -PathType Leaf) {
    $contentSigningReceipt = Read-JsonFile $contentSigningReceiptPath
}

$services = @(Get-ServiceObservations $ProgramRoot)
$roots = @((Get-RootObservation $ProgramRoot), (Get-RootObservation $DataRoot))
$admin = Get-AdminState
$url = Get-UrlObservation $ProductUrl
try { $portAvailable = Test-ForMeLoopbackPort 18765 } catch { $portAvailable = $null }
$firstInstall = Get-FirstInstallPrecondition $roots $services $portAvailable $admin

$os = Get-CimInstance Win32_OperatingSystem
$architecture = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE')

$result = [ordered]@{
    schema_version = 1
    artifact_type = 'forme-current-device-read-only-preflight'
    observed_at_utc = [DateTime]::UtcNow.ToString('o')
    source_commit = [string]$candidateReceipt.source_commit
    pipeline_receipt_path = $candidatePath
    pipeline_receipt_sha256 = Get-Sha256 $candidatePath
    candidate_release_id = [string]$candidateReceipt.release_id
    candidate_release_digest = if ($contentSigningReceipt) { [string]$contentSigningReceipt.release_digest } else { $null }
    installer_path = $installerPath
    installer_sha256 = $installerHash
    authenticode_status = if ($nativeSigningReceipt) { [string]$nativeSigningReceipt.signature_status } else { 'UNVERIFIABLE' }
    signer_thumbprint = if ($nativeSigningReceipt) { [string]$nativeSigningReceipt.certificate.thumbprint } else { $null }
    signer_subject = if ($nativeSigningReceipt) { [string]$nativeSigningReceipt.certificate.subject } else { $null }
    content_signing_key_id = if ($contentSigningReceipt) { [string]$contentSigningReceipt.key_id } else { $null }
    formal_signing_acceptance = 'NOT_ASSESSED'
    admin_shell = $admin
    os = [ordered]@{
        name = [string]$os.Caption
        version = [string]$os.Version
        os_build = [string]$os.BuildNumber
        os_architecture = [string]$os.OSArchitecture
        processor_architecture = $architecture
    }
    fixed_roots = $roots
    data_root = [ordered]@{
        path = $DataRoot
        state = [string]($roots | Where-Object path -eq $DataRoot | Select-Object -First 1).state
    }
    services = $services
    listening_ports = Get-ListeningPorts @(18765, 18766, 18767, 18768)
    product_url = $url
    installer_port_available = $portAvailable
    installation_manifest = Get-ManifestObservation $DataRoot
    active_release_host_evidence = 'UNVERIFIABLE'
    pending_operation = 'UNVERIFIABLE'
    first_install_precondition = $firstInstall
    native_installation = 'not_performed'
    product_acceptance = 'not_performed'
}

$bytes = [Text.Encoding]::UTF8.GetBytes(($result | ConvertTo-Json -Depth 16) + [Environment]::NewLine)
Assert-EvidenceOutput $outPath $protectedRoots
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($outPath))
Assert-EvidenceOutput $outPath $protectedRoots
$stream = [IO.File]::Open($outPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
Write-Output $outPath
