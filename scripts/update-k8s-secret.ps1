<#
.SYNOPSIS
    Safely updates a single runtime key in Kubernetes Secret/conn3ct-secrets on London (lon1) or Atlanta (atl1).

.DESCRIPTION
    Supports both interactive prompts (when run with no flags) and CLI flags.
    - Verifies the target cluster API server UUID before reading or mutating.
    - Blocks accidental edits on London while S2-A quarantine (replicas=0 / rv=52136955) is active unless -AllowQuarantinedLon1 is set.
    - Updates only the target key in memory via 'kubectl replace -f -' (never 'kubectl apply', avoiding plaintext annotations).
    - Automatically restarts the consuming Deployments unless -NoRestart is specified.

.EXAMPLE
    .\scripts\update-k8s-secret.ps1
    # Interactive mode: prompts for cluster, key name, masked secret value, and confirmation.

.EXAMPLE
    .\scripts\update-k8s-secret.ps1 -Cluster london -KeyName SPITCH_API_KEY
    # Flag + masked prompt mode (recommended so secret value is not saved in shell history).

.EXAMPLE
    .\scripts\update-k8s-secret.ps1 -Cluster lon1 -KeyName DEEPGRAM_API_KEY -Value "dg_..." -Force
    # Non-interactive flag mode.
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Cluster = "",

    [Parameter(Position = 1)]
    [string]$KeyName = "",

    [Parameter(Position = 2)]
    [object]$Value = $null,

    [switch]$NoRestart,

    [switch]$Force,

    [switch]$AllowQuarantinedLon1
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$KubectlBin = if (-not [string]::IsNullOrWhiteSpace($env:KONN3CT_KUBECTL_BIN)) { $env:KONN3CT_KUBECTL_BIN } else { "kubectl" }

$ClusterTargets = @{
    lon1 = @{
        Short   = "lon1"
        Label   = "London Staging (lon1)"
        Context = "do-lon1-k8s-1-36-0-do-2-lon1-178281stag"
        Server  = "https://eadab830-d0e8-4cc6-9b9a-6c5dfc953ef8.k8s.ondigitalocean.com"
    }
    atl1 = @{
        Short   = "atl1"
        Label   = "Atlanta Production (atl1)"
        Context = "do-atl1-k8s-1-35-1-do-5-atl1-newkonn3ct"
        Server  = "https://bbc4123a-3e78-4cf5-8db8-ef1acab80fd1.k8s.ondigitalocean.com"
    }
}

function Resolve-TargetCluster {
    param([string]$RawInput)
    $norm = $RawInput.Trim().ToLowerInvariant()
    switch ($norm) {
        "1"       { return $ClusterTargets["lon1"] }
        "lon1"    { return $ClusterTargets["lon1"] }
        "london"  { return $ClusterTargets["lon1"] }
        "staging" { return $ClusterTargets["lon1"] }
        "2"       { return $ClusterTargets["atl1"] }
        "atl1"    { return $ClusterTargets["atl1"] }
        "atlanta" { return $ClusterTargets["atl1"] }
        "prod"    { return $ClusterTargets["atl1"] }
        "production" { return $ClusterTargets["atl1"] }
        default   { return $null }
    }
}

function Get-ConsumingDeployments {
    param([Parameter(Mandatory = $true)][string]$Key)
    $FrontendKeys  = @("NEXT_PUBLIC_BACKEND_DOMAIN","JWT_SECRET","DO_SPACES_ENDPOINT","DO_SPACES_REGION","DO_SPACES_KEY","DO_SPACES_SECRET","DO_SPACES_BUCKET","TELEMETRY_S3_BUCKET_NAME","OPENAI_API_KEY","NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY","BOT_SECRET","NEXT_PUBLIC_MEETING_ONLY_MODE","S3_FORCE_PATH_STYLE")
    $MediaSkipKeys = @("ODOO_URL","ODOO_DB","ODOO_USER","ODOO_API_KEY","NEXT_PUBLIC_BACKEND_DOMAIN","NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY","NEXT_PUBLIC_MEETING_ONLY_MODE")
    $SigSkipKeys   = @("NEXT_PUBLIC_BACKEND_DOMAIN","NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY","NEXT_PUBLIC_MEETING_ONLY_MODE")

    $List = New-Object System.Collections.Generic.List[string]
    $List.Add("conn3ct-recorder")
    if ($MediaSkipKeys -notcontains $Key) { $List.Add("conn3ct-media") }
    if ($SigSkipKeys   -notcontains $Key) { $List.Add("conn3ct-signaling") }
    if ($FrontendKeys  -contains    $Key) { $List.Add("conn3ct-frontend") }
    return @($List.ToArray())
}

# 1. Resolve Cluster (via -Cluster flag or interactive prompt)
if ([string]::IsNullOrWhiteSpace($Cluster)) {
    Write-Host ""
    Write-Host "Select target Kubernetes cluster:" -ForegroundColor Cyan
    Write-Host "  [1] London Staging     (do-lon1-k8s-1-36-0-do-2-lon1-178281stag)"
    Write-Host "  [2] Atlanta Production (do-atl1-k8s-1-35-1-do-5-atl1-newkonn3ct)"
    $Cluster = Read-Host -Prompt "Enter 1 (london) or 2 (atlanta)"
}
$Target = Resolve-TargetCluster -RawInput $Cluster
if ($null -eq $Target) {
    throw "Invalid cluster '$Cluster'. Expected 'london'/'lon1'/'1' or 'atlanta'/'atl1'/'2'."
}

# 2. Resolve KeyName (via -KeyName flag or interactive prompt)
if ([string]::IsNullOrWhiteSpace($KeyName)) {
    $KeyName = Read-Host -Prompt "Enter Secret key name (e.g. SPITCH_API_KEY, YARNGPT_API_KEY, DEEPGRAM_API_KEY)"
}
$KeyName = $KeyName.Trim()
if ($KeyName -notmatch '^[A-Z0-9_]+$') {
    throw "Invalid Secret key name '$KeyName'. Must be non-empty UPPER_SNAKE_CASE (letters, digits, underscores)."
}

# 3. Resolve Secret Value (via -Value flag or masked SecureString prompt) and convert to Base64 in memory
$Bstr = [System.IntPtr]::Zero
$PlainVal = $null
$B64Value = $null
try {
    if ($null -eq $Value) {
        $SecInput = Read-Host -Prompt "Enter NEW value for [$KeyName] on [$($Target.Label)]" -AsSecureString
        if ($null -eq $SecInput -or $SecInput.Length -eq 0) {
            throw "Aborted: Secret value cannot be empty."
        }
        $Bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecInput)
        $PlainVal = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($Bstr)
    } elseif ($Value -is [System.Security.SecureString]) {
        if ($Value.Length -eq 0) {
            throw "Aborted: Secret value cannot be empty."
        }
        $Bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($Value)
        $PlainVal = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($Bstr)
    } else {
        $PlainVal = [string]$Value
    }

    if ([string]::IsNullOrWhiteSpace($PlainVal)) {
        throw "Aborted: Secret value cannot be empty or whitespace."
    }
    $B64Value = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($PlainVal))
} finally {
    if ($Bstr -ne [System.IntPtr]::Zero) {
        [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr)
    }
    $PlainVal = $null
}

try {
    $Ctx = $Target.Context

    # 4. Verify cluster API server URL matches expected DigitalOcean cluster UUID
    $global:LASTEXITCODE = 0
    $LiveServer = (& $KubectlBin config view --minify --context $Ctx -o jsonpath="{.clusters[0].cluster.server}" 2>&1) -join ""
    if ($LASTEXITCODE -ne 0 -or $LiveServer.Trim() -ne $Target.Server) {
        throw "Cluster server verification failed for '$Ctx': got '$LiveServer', expected '$($Target.Server)'."
    }

    # 5. Fetch current Secret/conn3ct-secrets and check London S2-A quarantine guard
    $global:LASTEXITCODE = 0
    $SecretRaw = (& $KubectlBin --context $Ctx get secret conn3ct-secrets -n default -o json 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to read Secret/conn3ct-secrets on $($Target.Label): $SecretRaw"
    }
    $SecretObj = $SecretRaw | ConvertFrom-Json
    $PreRv     = [string]$SecretObj.metadata.resourceVersion

    $global:LASTEXITCODE = 0
    $SigRaw = (& $KubectlBin --context $Ctx get deployment conn3ct-signaling -n default -o json 2>&1) -join "`n"
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to inspect deployment/conn3ct-signaling on $($Target.Label): $SigRaw"
    }
    $SigObj = $SigRaw | ConvertFrom-Json
    $SigRepProp = $SigObj.spec.PSObject.Properties["replicas"]
    $SigReplicas = if ($null -ne $SigRepProp -and $null -ne $SigRepProp.Value) { [int]$SigRepProp.Value } else { 1 }

    if ($Target.Short -eq "lon1" -and ($SigReplicas -eq 0 -or $PreRv -eq "52136955") -and -not $AllowQuarantinedLon1) {
        throw "HOLD GUARD: London is currently in S2-A quarantined state (conn3ct-signaling replicas=$SigReplicas, Secret rv=$PreRv). Complete S2-A Rev 2.2 recovery before updating London secrets."
    }

    if ($null -eq $SecretObj.PSObject.Properties["data"] -or $null -eq $SecretObj.data) {
        $SecretObj | Add-Member -NotePropertyName "data" -NotePropertyValue ([PSCustomObject]@{}) -Force
    }
    $KeyExists = ($null -ne $SecretObj.data.PSObject.Properties[$KeyName])
    $ActionLabel = if ($KeyExists) { "UPDATE existing key" } else { "ADD new key" }
    $RestartTargets = if ($NoRestart) { @() } else { Get-ConsumingDeployments -Key $KeyName }

    # 6. Interactive confirmation summary (unless -Force is specified)
    if (-not $Force) {
        Write-Host ""
        Write-Host "=== Kubernetes Secret Update Summary ===" -ForegroundColor Yellow
        Write-Host "  Cluster     : $($Target.Label) ($Ctx)"
        Write-Host "  Secret      : default/conn3ct-secrets (current rv=$PreRv)"
        Write-Host "  Operation   : $ActionLabel [$KeyName]"
        if ($NoRestart) {
            Write-Host "  Pod Restart : SKIPPED (-NoRestart)"
        } else {
            Write-Host "  Pod Restart : $($RestartTargets -join ', ')"
        }
        if ($Target.Short -eq "atl1" -and -not $NoRestart) {
            Write-Warning "PRODUCTION NOTICE: conn3ct-signaling and conn3ct-media use Recreate strategy. Run only in an approved 01:00-02:00 UTC zero-active-room window!"
        }
        $Confirm = Read-Host -Prompt "Proceed with Secret update? (y/N)"
        if ($Confirm.Trim().ToLowerInvariant() -notin @("y", "yes")) {
            Write-Host "Cancelled -- zero changes made." -ForegroundColor Yellow
            exit 0
        }
    }

    # 7. Strip any plaintext apply annotation, update key in memory, and execute resourceVersion-locked kubectl replace
    $AnnProp = $SecretObj.metadata.PSObject.Properties["annotations"]
    if ($null -ne $AnnProp -and $null -ne $AnnProp.Value) {
        if ($null -ne $AnnProp.Value.PSObject.Properties["kubectl.kubernetes.io/last-applied-configuration"]) {
            $AnnProp.Value.PSObject.Properties.Remove("kubectl.kubernetes.io/last-applied-configuration")
        }
    }

    $SecretObj.data | Add-Member -NotePropertyName $KeyName -NotePropertyValue $B64Value -Force
    $PayloadJson = $SecretObj | ConvertTo-Json -Depth 10 -Compress

    $global:LASTEXITCODE = 0
    $ReplaceOut = ($PayloadJson | & $KubectlBin --context $Ctx replace -f - 2>&1) -join "`n"
    $PayloadJson = $null
    if ($LASTEXITCODE -ne 0) {
        throw "kubectl replace failed on Secret/conn3ct-secrets: $ReplaceOut"
    }

    $PostSec = (& $KubectlBin --context $Ctx get secret conn3ct-secrets -n default -o json | ConvertFrom-Json)
    $PostRv  = [string]$PostSec.metadata.resourceVersion
    Write-Host "[OK] Updated [$KeyName] in $($Target.Label) Secret/conn3ct-secrets (rv: $PreRv -> $PostRv)." -ForegroundColor Green

    # 8. Restart consuming Deployments (skipping any deployment currently scaled to 0)
    foreach ($Dep in $RestartTargets) {
        $DepObj = (& $KubectlBin --context $Ctx get deployment $Dep -n default -o json | ConvertFrom-Json)
        $RepProp = $DepObj.spec.PSObject.Properties["replicas"]
        $RepCount = if ($null -ne $RepProp -and $null -ne $RepProp.Value) { [int]$RepProp.Value } else { 1 }
        if ($RepCount -eq 0) {
            Write-Host "[SKIP] deployment/$Dep has spec.replicas=0; skipping restart." -ForegroundColor DarkGray
            continue
        }

        Write-Host "Restarting deployment/$Dep (replicas=$RepCount)..." -ForegroundColor Cyan
        $global:LASTEXITCODE = 0
        $null = & $KubectlBin --context $Ctx rollout restart "deployment/$Dep" -n default
        if ($LASTEXITCODE -ne 0) {
            throw "kubectl rollout restart failed for deployment/$Dep."
        }
        $global:LASTEXITCODE = 0
        & $KubectlBin --context $Ctx rollout status "deployment/$Dep" -n default --timeout=180s
        if ($LASTEXITCODE -ne 0) {
            throw "Rollout status check timed out or failed for deployment/$Dep."
        }
    }

    Write-Host "[COMPLETE] Secret [$KeyName] updated cleanly on $($Target.Label)." -ForegroundColor Green
} finally {
    $B64Value = $null
    $SecretObj = $null
}
