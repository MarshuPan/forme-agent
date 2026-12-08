# Pure and disposable tests for the signed release-inbox boundary.
# They never read or write the installed ForMe roots and never call Host.
[CmdletBinding()]
param()
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$scriptPath = Join-Path $repo 'tools\windows\release-inbox.ps1'
$tokens = $null; $errors = $null
[Management.Automation.Language.Parser]::ParseFile($scriptPath, [ref]$tokens, [ref]$errors) | Out-Null
if ($errors.Count) { throw 'release-inbox script has syntax errors' }
. $scriptPath -Candidate (Join-Path $repo 'missing-pipeline-receipt.json') -ReleaseDigest ('sha256:' + ('0' * 64))

$script:passed = 0
function Assert-That([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Assert-Refused([scriptblock]$Action) {
    $refused = $false
    try { & $Action | Out-Null } catch { $refused = $true }
    Assert-That $refused 'Expected the input to be refused'
}
function Test-Case([string]$Name, [scriptblock]$Action) {
    & $Action
    $script:passed++
    Write-Host "[PASS] $Name"
}

$tempRoot = [IO.Path]::GetTempPath().TrimEnd('\')
$scratch = Join-Path $tempRoot ('forme-release-inbox-test-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($scratch) | Out-Null
try {
    Test-Case 'safe relative paths reject traversal and device aliases' {
        Assert-That (Test-SafeInboxRelative 'content/bin/forme.exe') 'valid relative path rejected'
        Assert-That (-not (Test-SafeInboxRelative '../outside')) 'parent traversal accepted'
        Assert-That (-not (Test-SafeInboxRelative 'C:/outside')) 'drive path accepted'
        Assert-That (-not (Test-SafeInboxRelative 'content/CON')) 'device alias accepted'
    }

    Test-Case 'manifest rows are bounded and normalized' {
        $manifest = [pscustomobject]@{ schema_version = 1; target = 'windows_x86_64'; release_id = 'test-release'; files = @(
            [pscustomobject]@{ relative_path = 'bin/test.exe'; digest = ('sha256:' + ('a' * 64)); size = 1 }
        ) }
        $rows = @(Get-InboxManifestFiles $scratch $manifest)
        Assert-That ($rows.Count -eq 3) 'manifest envelope row count changed'
        Assert-That ($rows[2].relative -ceq 'content\bin\test.exe') 'content path was not normalized'
        $manifest.files[0].relative_path = '../outside'
        Assert-Refused { Get-InboxManifestFiles $scratch $manifest }
    }

    Test-Case 'manifest rejects oversized total' {
        $manifest = [pscustomobject]@{ schema_version = 1; target = 'windows_x86_64'; release_id = 'test-release'; files = @(
            [pscustomobject]@{ relative_path = 'a'; digest = ('sha256:' + ('a' * 64)); size = 8GB },
            [pscustomobject]@{ relative_path = 'b'; digest = ('sha256:' + ('b' * 64)); size = 8GB },
            [pscustomobject]@{ relative_path = 'c'; digest = ('sha256:' + ('c' * 64)); size = 1 }
        ) }
        Assert-Refused { Get-InboxManifestFiles $scratch $manifest }
    }

    $candidate = Join-Path $scratch 'pipeline'
    $signed = Join-Path $candidate 'signed-release'
    [IO.Directory]::CreateDirectory((Join-Path $signed 'content\bin')) | Out-Null
    [IO.File]::WriteAllBytes((Join-Path $signed 'content\bin\test.exe'), [byte[]](97))
    $fileDigest = 'sha256:' + (Get-FileHash -LiteralPath (Join-Path $signed 'content\bin\test.exe') -Algorithm SHA256).Hash.ToLowerInvariant()
    $manifestValue = [ordered]@{ schema_version = 1; release_id = 'test-release'; target = 'windows_x86_64'; signature_ref = 'test-key'; files = @(
        [ordered]@{ schema_version = 1; relative_path = 'bin/test.exe'; digest = $fileDigest; size = 1 }
    ) }
    $manifestBytes = [Text.UTF8Encoding]::new($false).GetBytes(($manifestValue | ConvertTo-Json -Compress -Depth 8))
    [IO.File]::WriteAllBytes((Join-Path $signed 'manifest.json'), $manifestBytes)
    [IO.File]::WriteAllBytes((Join-Path $signed 'signature.ed25519'), [byte[]]::new(64))
    $digest = 'sha256:' + (Get-FileHash -LiteralPath (Join-Path $signed 'manifest.json') -Algorithm SHA256).Hash.ToLowerInvariant()
    $receipt = [ordered]@{ schema_version = 1; product = 'forme'; profile = 'release'; target = 'windows-x86_64'; status = 'pass'; release_artifact_ready = $true; dirty_before = $false; dirty_after = $false; source_commit = ('a' * 40); source_commit_after = ('a' * 40); release_id = 'test-release'; artifacts = @([ordered]@{ kind = 'signed-release'; path = 'signed-release' }) }
    [IO.File]::WriteAllText((Join-Path $candidate 'pipeline-receipt.json'), ($receipt | ConvertTo-Json -Compress -Depth 8))

    Test-Case 'pipeline receipt binds the sibling signed release exactly' {
        $package = Get-InboxCandidate (Join-Path $candidate 'pipeline-receipt.json') $digest ([ordered]@{ source_commit=$null; pipeline_receipt_sha256=$null; release_id=$null; trust_key_id=$null })
        Assert-That ($package.root -ieq $signed) 'signed-release path did not resolve under pipeline root'
    }

    Test-Case 'pipeline receipt refuses an escaping artifact path' {
        $escaped = [ordered]@{} + $receipt
        $escaped.artifacts = @([ordered]@{ kind = 'signed-release'; path = '..\outside' })
        [IO.File]::WriteAllText((Join-Path $candidate 'pipeline-receipt.json'), ($escaped | ConvertTo-Json -Compress -Depth 8))
        Assert-Refused { Get-InboxCandidate (Join-Path $candidate 'pipeline-receipt.json') $digest ([ordered]@{ source_commit=$null; pipeline_receipt_sha256=$null; release_id=$null; trust_key_id=$null }) }
        [IO.File]::WriteAllText((Join-Path $candidate 'pipeline-receipt.json'), ($receipt | ConvertTo-Json -Compress -Depth 8))
    }

    Test-Case 'file digest and size mismatches are refused' {
        $row = [pscustomobject]@{ relative = 'content\bin\test.exe'; source = (Join-Path $signed 'content\bin\test.exe'); size = 2; digest = ('sha256:' + ('a' * 64)) }
        Assert-Refused { Assert-InboxFile $row }
        $row.size = 1; $row.digest = 'sha256:' + ('b' * 64)
        Assert-Refused { Assert-InboxFile $row }
    }

    Assert-That ($script:passed -eq 6) 'not all release-inbox cases ran'
    Write-Host 'Release inbox boundary: 6/6 PASS; installed roots and services untouched'
} finally {
    if (-not $scratch.StartsWith($tempRoot + '\', [StringComparison]::OrdinalIgnoreCase) -or
        -not (Test-Path -LiteralPath $scratch)) { throw 'Unsafe test cleanup root' }
    Remove-Item -LiteralPath $scratch -Recurse -Force
}
