<#
.SYNOPSIS
    Runs Prisma database migrations against the Kubernetes cluster via deployment/conn3ct-signaling.

.DESCRIPTION
    Because the runtime DATABASE_URL in conn3ct-secrets connects through a DigitalOcean Connection Pool (:25061/konn3ct-stg-blue-pool)
    as a non-owner app user ("ERROR: must be owner of table Room"), this script:
    1. Queries current_database(), current_user, and the owner of table "Room" via the pod's existing DATABASE_URL.
    2. First tries 'SET ROLE "<owner>"; ALTER TABLE ...' if no doadmin password was provided.
    3. If a doadmin password is provided (via masked prompt or -DoadminPassword), connects directly to the underlying
       PostgreSQL database on port 25060 as 'doadmin', applies the Room columns, baselines the 8 prior migrations (fixing P3005),
       and runs 'npx prisma migrate deploy'.

.EXAMPLE
    .\scripts\run-k8s-migrate.ps1 -Cluster staging

.EXAMPLE
    .\scripts\run-k8s-migrate.ps1 -Cluster prod
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$Cluster = "",

    [Parameter(Position = 1)]
    [string]$DoadminPassword = "",

    [switch]$TransferOwnershipToAppUser
)

$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest

$KubectlBin = if (-not [string]::IsNullOrWhiteSpace($env:KONN3CT_KUBECTL_BIN)) { $env:KONN3CT_KUBECTL_BIN } else { "kubectl" }

$ClusterTargets = @{
    staging = @{
        Short   = "staging"
        Label   = "Staging (k8s-1-36-0-do-2-lon1-178281stag)"
        Context = "do-lon1-k8s-1-36-0-do-2-lon1-178281stag"
    }
    prod = @{
        Short   = "prod"
        Label   = "Production (k8s-1-37-2-do-0-lon1-prod)"
        Context = "do-lon1-k8s-1-37-2-do-0-lon1-prod"
    }
}

function Resolve-TargetCluster {
    param([string]$RawInput)
    $norm = $RawInput.Trim().ToLowerInvariant()
    switch ($norm) {
        "1"                                        { return $ClusterTargets["staging"] }
        "stag"                                     { return $ClusterTargets["staging"] }
        "staging"                                  { return $ClusterTargets["staging"] }
        "lon1"                                     { return $ClusterTargets["staging"] }
        "london"                                   { return $ClusterTargets["staging"] }
        "k8s-1-36-0-do-2-lon1-178281stag"          { return $ClusterTargets["staging"] }
        "do-lon1-k8s-1-36-0-do-2-lon1-178281stag"  { return $ClusterTargets["staging"] }
        "2"                                        { return $ClusterTargets["prod"] }
        "prod"                                     { return $ClusterTargets["prod"] }
        "production"                               { return $ClusterTargets["prod"] }
        "lon1-prod"                                { return $ClusterTargets["prod"] }
        "k8s-1-37-2-do-0-lon1-prod"                { return $ClusterTargets["prod"] }
        "do-lon1-k8s-1-37-2-do-0-lon1-prod"        { return $ClusterTargets["prod"] }
        default                                    { return $null }
    }
}

if ([string]::IsNullOrWhiteSpace($Cluster)) {
    Write-Host ""
    Write-Host "Select target Kubernetes cluster for Prisma migration:" -ForegroundColor Cyan
    Write-Host "  [1] Staging    (do-lon1-k8s-1-36-0-do-2-lon1-178281stag | meetingapi.konn3ct.net)"
    Write-Host "  [2] Production (do-lon1-k8s-1-37-2-do-0-lon1-prod       | meetingapi.konn3ct.com)"
    $Cluster = Read-Host -Prompt "Enter 1 (staging) or 2 (prod)"
}

$Target = Resolve-TargetCluster -RawInput $Cluster
if ($null -eq $Target) {
    throw "Invalid cluster '$Cluster'. Expected 'staging'/'1' or 'prod'/'production'/'2'."
}

$Ctx = $Target.Context

if ([string]::IsNullOrWhiteSpace($DoadminPassword)) {
    Write-Host ""
    Write-Host "The runtime DB user does not own table 'Room'. Enter the DigitalOcean PostgreSQL 'doadmin' password for $($Target.Label) (or press Enter to try 'SET ROLE' first):" -ForegroundColor Yellow
    $SecPass = Read-Host -Prompt "doadmin password" -AsSecureString
    if ($null -ne $SecPass -and $SecPass.Length -gt 0) {
        $Bstr = [System.Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecPass)
        try {
            $DoadminPassword = [System.Runtime.InteropServices.Marshal]::PtrToStringBSTR($Bstr)
        } finally {
            [System.Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr)
        }
    }
}

$NodeRunner = @'
const { execSync } = require("child_process");
const { PrismaClient } = require("@prisma/client");

(async () => {
  const rawUrl = process.env.DATABASE_URL;
  if (!rawUrl) {
    console.error("Missing DATABASE_URL in container");
    process.exit(1);
  }

  // 1. Discover real underlying database name, current_user, and owner of table "Room"
  const probe = new PrismaClient();
  let realDbName = "";
  let appUser = "";
  let tableOwner = "doadmin";
  try {
    const rows = await probe.$queryRawUnsafe(`
      SELECT
        current_database() AS db,
        current_user AS usr,
        (SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'Room') AS owner
    `);
    if (rows && rows[0]) {
      realDbName = rows[0].db;
      appUser = rows[0].usr;
      tableOwner = rows[0].owner || "doadmin";
    }
    console.log(`[Probe] Underlying DB: '${realDbName}', Current Pool User: '${appUser}', Room Table Owner: '${tableOwner}'`);
  } finally {
    await probe.$disconnect();
  }

  const parsed = new URL(rawUrl);
  const doadminPass = process.env.DOADMIN_PASS || "";

  let targetUrl = rawUrl;
  if (doadminPass) {
    parsed.username = tableOwner || "doadmin";
    parsed.password = doadminPass;
    // Connect directly to DigitalOcean PostgreSQL port 25060 and the real underlying DB name (bypassing the :25061 pool)
    if (parsed.port === "25061") {
      parsed.port = "25060";
    }
    if (realDbName) {
      parsed.pathname = `/${realDbName}`;
    }
    parsed.searchParams.delete("pgbouncer");
    targetUrl = parsed.toString();
    console.log(`[Connect] Connecting directly as '${parsed.username}' to ${parsed.hostname}:${parsed.port}${parsed.pathname}`);
  } else {
    console.log(`[Connect] No doadmin password supplied; trying SET ROLE "${tableOwner}" with user '${appUser}'`);
  }

  const env = { ...process.env, DATABASE_URL: targetUrl };

  function runSql(sql) {
    execSync("npx prisma db execute --stdin --schema prisma/schema.prisma", {
      input: sql,
      stdio: ["pipe", "inherit", "inherit"],
      env,
    });
  }

  const safeOwner = (tableOwner || "doadmin").replace(/"/g, '""');
  const setRolePrefix = doadminPass ? "" : `SET ROLE "${safeOwner}"; `;

  // 2. Apply idempotent Room columns
  console.log("[1/2] Applying Room.brandingImage and Room.meetingMaxDuration columns...");
  runSql(`${setRolePrefix}ALTER TABLE "Room" ADD COLUMN IF NOT EXISTS "brandingImage" TEXT, ADD COLUMN IF NOT EXISTS "meetingMaxDuration" INTEGER;`);

  if (process.env.TRANSFER_OWNERSHIP === "1" && appUser && appUser !== tableOwner) {
    const safeUser = appUser.replace(/"/g, '""');
    console.log(`[Ownership] Transferring ownership of table "Room" to '${appUser}'...`);
    runSql(`${setRolePrefix}ALTER TABLE "Room" OWNER TO "${safeUser}";`);
  }

  // 3. Baseline existing 8 migrations if needed and run prisma migrate deploy
  const baseline = [
    "20260505101518_init_postgres",
    "20260505104702_add_scheduling",
    "20260505124305_add_telephony",
    "20260505131006_add_ai_models",
    "20260527_add_room_fields",
    "20260527160000_baseline_drift",
    "20260701000000_add_room_feature_flags",
    "20260812000000_add_large_room_fields"
  ];

  console.log("[2/2] Running prisma migrate deploy...");
  try {
    execSync("npx prisma migrate deploy --schema prisma/schema.prisma", { stdio: "inherit", env });
  } catch (err) {
    console.log("Baselining prior 8 migrations and retrying prisma migrate deploy...");
    for (const m of baseline) {
      try {
        execSync(`npx prisma migrate resolve --applied ${m} --schema prisma/schema.prisma`, { stdio: "inherit", env });
      } catch (_) {}
    }
    execSync("npx prisma migrate deploy --schema prisma/schema.prisma", { stdio: "inherit", env });
  }
  console.log("Migration completed successfully!");
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
'@

$B64Script = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($NodeRunner))
$B64Pass   = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($DoadminPassword))
$TransferFlag = if ($TransferOwnershipToAppUser) { "1" } else { "0" }

$ContainerCmd = "export TRANSFER_OWNERSHIP='$TransferFlag' && export DOADMIN_PASS=`$(printf '%s' '$B64Pass' | base64 -d) && printf '%s' '$B64Script' | base64 -d | node -"

$global:LASTEXITCODE = 0
& $KubectlBin --context $Ctx exec -n default deployment/conn3ct-signaling -c backend -- sh -c $ContainerCmd
if ($LASTEXITCODE -ne 0) {
    throw "Migration failed on $($Target.Label)."
}
