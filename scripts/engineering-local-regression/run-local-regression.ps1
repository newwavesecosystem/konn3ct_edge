param(
  [string]$OutDir = "$PSScriptRoot\output",
  [string]$RoomSlug = "f2c4ced9",
  [string]$BlackoutDurations = "5,15,20"
)

$ErrorActionPreference = "Stop"
New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
New-Item -ItemType Directory -Force -Path "$OutDir\screenshots","$OutDir\sender_telemetry","$OutDir\receiver_telemetry" | Out-Null

# Capture host resource utilisation snapshot
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$resSnapshot = @{
  capturedAt = (Get-Date).ToUniversalTime().ToString("o")
  os = "$($os.Caption) $($os.Version)"
  cpuName = $cpu.Name
  cpuCores = $cpu.NumberOfCores
  logicalProcessors = $cpu.NumberOfLogicalProcessors
  totalMemoryMB = [math]::Round($os.TotalVisibleMemorySize / 1024, 1)
  freeMemoryMB = [math]::Round($os.FreePhysicalMemory / 1024, 1)
  dockerVersion = (docker --version)
}
$resSnapshot | ConvertTo-Json -Depth 4 | Set-Content "$OutDir\resource_utilisation.json"

# Capture build identity from running endpoints
$feVer = Invoke-RestMethod http://127.0.0.1:3001/api/version
$beVer = Invoke-RestMethod http://127.0.0.1:3000/health
$gitSha = (git rev-parse HEAD).Trim()
@{
  gitCommitSha = $gitSha
  gitBranch = (git rev-parse --abbrev-ref HEAD).Trim()
  frontend = $feVer
  backend = $beVer
} | ConvertTo-Json -Depth 4 | Set-Content "$OutDir\build_information.json"

Copy-Item "$PSScriptRoot\coverage_matrix.json" "$OutDir\coverage_matrix.json" -Force
Remove-Item -Force -ErrorAction SilentlyContinue "$OutDir\sender_cmd.txt","$OutDir\sender_cmd.txt.tmp","$OutDir\sender_ack.txt"

# Launch Sender & Receiver in two isolated Docker containers
$senderJob = Start-Job -ScriptBlock {
  param($scriptsDir, $outDir, $room)
  docker run --rm --name konn3ct-qa-sender --network konn3ct-qa-net --cap-add=NET_ADMIN --add-host=host.docker.internal:host-gateway `
    -v "${scriptsDir}:/scripts:ro" -v "${outDir}:/work" `
    -e TARGET_URL=http://localhost:3001 -e ROOM_SLUG=$room -e NETEM_IFACE=eth0 -e WORK_DIR=/work `
    mcr.microsoft.com/playwright:v1.58.0-jammy bash -lc `
    "apt-get update -qq && apt-get install -y -qq iptables socat >/dev/null 2>&1; mkdir -p /tmp/pw && cd /tmp/pw && npm init -y >/dev/null 2>&1 && npm install --no-save playwright@1.58.0 >/dev/null 2>&1; cp /scripts/sender_peer.mjs /tmp/pw/; socat TCP-LISTEN:3001,fork,reuseaddr TCP:host.docker.internal:3001 & socat TCP-LISTEN:3000,fork,reuseaddr TCP:konn3ct-qa-backend:3000 & sleep 1; node /tmp/pw/sender_peer.mjs"
} -ArgumentList $PSScriptRoot, $OutDir, $RoomSlug

docker run --rm --name konn3ct-qa-receiver --network konn3ct-qa-net --add-host=host.docker.internal:host-gateway `
  -v "${PSScriptRoot}:/scripts:ro" -v "${OutDir}:/work" `
  -e TARGET_URL=http://localhost:3001 -e ROOM_SLUG=$RoomSlug -e WORK_DIR=/work -e BLACKOUT_DURATIONS=$BlackoutDurations `
  mcr.microsoft.com/playwright:v1.58.0-jammy bash -lc `
  "apt-get update -qq && apt-get install -y -qq socat >/dev/null 2>&1; mkdir -p /tmp/pw && cd /tmp/pw && npm init -y >/dev/null 2>&1 && npm install --no-save playwright@1.58.0 >/dev/null 2>&1; cp /scripts/receiver_peer.mjs /tmp/pw/; socat TCP-LISTEN:3001,fork,reuseaddr TCP:host.docker.internal:3001 & socat TCP-LISTEN:3000,fork,reuseaddr TCP:konn3ct-qa-backend:3000 & sleep 1; node /tmp/pw/receiver_peer.mjs"

$exitCode = $LASTEXITCODE
Wait-Job $senderJob | Out-Null
Remove-Job $senderJob -Force
exit $exitCode
