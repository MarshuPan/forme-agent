<#
.SYNOPSIS
    Capture a read-only Windows product preflight for the current device.

.DESCRIPTION
    This command observes a candidate receipt and the installed Windows
    appliance. It never invokes the installer, changes a service, writes a
    product directory, or reads credential bodies. Protected installation
    fields are reported as UNVERIFIABLE when the current token cannot read
    them.
##>
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Candidate,
    [Parameter(Mandatory)][string]$Out,
    [string]$ProgramRoot = (Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'ForMe'),
    [string]$DataRoot = (Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'ForMe'),
    [string]$ProductUrl = 'http://127.0.0.1:18765/'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Get-Sha256 {
    param([Parameter(Mandatory)][string]$Path)
    return 'sha256:' + (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Read-JsonFile {
    param([Parameter(Mandatory)][string]$Path)
    return Get-Content -LiteralPath $Path -Raw -Encoding UTF8 | ConvertFrom-Json
}

function Get-AdminState {
    $identity = [Security.Principal.WindowsIdentity]::GetCurrent()
    $principal = [Security.Principal.WindowsPrincipal]::new($identity)
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}

function Get-RootObservation {
    param([Parameter(Mandatory)][string]$Path)
    $row = [ordered]@{ path = $Path; exists = $false; state = 'MISSING' }
    try {
        $item = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        $row.exists = $true
        if (-not $item.PSIsContainer) {
            $row.state = 'UNEXPECTED_FILE'
            return [pscustomobject]$row
        }
        $row.state = 'READABLE'
        $row.empty = (@(Get-ChildItem -LiteralPath $Path -Force -ErrorAction Stop | Select-Object -First 1).Count -eq 0)
    } catch {
        if ($_.Exception -is [UnauthorizedAccessException] -or $_.CategoryInfo.Category -eq 'PermissionDenied') {
            $row.exists = $true
            $row.state = 'UNVERIFIABLE'
            $row.reason = 'protected path is not readable by the current token'
        } elseif (Test-Path -LiteralPath $Path -ErrorAction SilentlyContinue) {
            $row.exists = $true
            $row.state = 'UNVERIFIABLE'
            $row.reason = 'path exists but its state could not be read'
        } else {
            $row.reason = 'path is absent'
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
        $service = Get-CimInstance Win32_Service -Filter ("Name='{0}'" -f $name) -ErrorAction SilentlyContinue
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
    $rows = @()
    foreach ($port in $Ports) {
        $listeners = @()
        try {
            $listeners = @(Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction Stop |
                ForEach-Object {
                    [pscustomobject][ordered]@{ address = [string]$_.LocalAddress; pid = [int]$_.OwningProcess }
                })
        } catch {
            $lines = @(netstat.exe -ano -p tcp | Select-String (':{0}\s' -f $port))
            foreach ($line in $lines) {
                $parts = ($line.ToString().Trim() -split '\s+')
                if ($parts.Count -ge 5 -and $parts[3] -eq 'LISTENING') {
                    $address = ($parts[1] -split ':')[0]
                    $listeners += [pscustomobject][ordered]@{ address = $address; pid = [int]$parts[4] }
                }
            }
        }
        $rows += [pscustomobject][ordered]@{ port = $port; listeners = @($listeners) }
    }
    return $rows
}

function Get-UrlObservation {
    param([Parameter(Mandatory)][string]$Url)
    try {
        $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 10 -ErrorAction Stop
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

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'Current-device preflight requires Windows'
}

$candidatePath = [IO.Path]::GetFullPath($Candidate)
if (-not (Test-Path -LiteralPath $candidatePath -PathType Leaf)) { throw 'Candidate receipt does not exist' }
$candidateReceipt = Read-JsonFile $candidatePath
$candidateDirectory = Split-Path -Parent $candidatePath
$installerArtifact = @($candidateReceipt.artifacts | Where-Object kind -eq 'authenticode-installer' | Select-Object -First 1)
$installerPath = $null
$installerHash = $null
$contentSigningReceipt = $null
$nativeSigningReceipt = $null
if ($installerArtifact.Count -eq 1) {
    $installerPath = Join-Path $candidateDirectory ([string]$installerArtifact[0].path)
    if (Test-Path -LiteralPath $installerPath -PathType Leaf) {
        $installerHash = Get-Sha256 $installerPath
        $signingReceiptPath = "$installerPath.signing-receipt.json"
        if (Test-Path -LiteralPath $signingReceiptPath -PathType Leaf) {
            $nativeSigningReceipt = Read-JsonFile $signingReceiptPath
        }
    }
}
$contentSigningReceiptPath = Join-Path $candidateDirectory 'signed-release\signing-receipt.json'
if (Test-Path -LiteralPath $contentSigningReceiptPath -PathType Leaf) {
    $contentSigningReceipt = Read-JsonFile $contentSigningReceiptPath
}

$services = @(Get-ServiceObservations $ProgramRoot)
$roots = @((Get-RootObservation $ProgramRoot), (Get-RootObservation $DataRoot))
$registered = @($services | Where-Object registered)
$url = Get-UrlObservation $ProductUrl
$existingRoot = @($roots | Where-Object {
    $_.exists -and $_.state -ne 'MISSING' -and -not ($_.state -eq 'READABLE' -and $_.empty -eq $true)
}).Count -gt 0
$productUrlInUse = $url.PSObject.Properties.Name -contains 'status_code' -and [int]$url.status_code -ne 404
$firstInstall = if ($registered.Count -gt 0 -or $existingRoot) {
    'BLOCKED_EXISTING_FIXED_INSTALLATION'
} elseif ($productUrlInUse) {
    'BLOCKED_PRODUCT_URL_IN_USE'
} else {
    'READY'
}

$os = Get-CimInstance Win32_OperatingSystem
$architecture = [Environment]::GetEnvironmentVariable('PROCESSOR_ARCHITECTURE')
$outPath = [IO.Path]::GetFullPath($Out)
$outDirectory = Split-Path -Parent $outPath
New-Item -ItemType Directory -Path $outDirectory -Force | Out-Null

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
    admin_shell = [bool](Get-AdminState)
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
    installation_manifest = Get-ManifestObservation $DataRoot
    active_release_host_evidence = 'UNVERIFIABLE'
    pending_operation = 'UNVERIFIABLE'
    first_install_precondition = $firstInstall
    native_installation = 'not_performed'
    product_acceptance = 'not_performed'
}

$result | ConvertTo-Json -Depth 16 | Set-Content -LiteralPath $outPath -Encoding UTF8
Write-Output $outPath
