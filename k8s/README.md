# Conn3ct Kubernetes Manifests (Kustomize Base & Overlays)

This directory contains the Kubernetes deployment manifests for the Conn3ct Meeting infrastructure, organized with **Kustomize Base & Overlays** to support DigitalOcean Managed Kubernetes (Test & Prod) and On-Premise/Bare-Metal deployments (1gov) with identical container images and zero-downtime rollouts.

---

## Directory Structure

```
k8s/
├── base/                                # Shared base templates, services, env vars & ingress
│   ├── kustomization.yaml
│   ├── frontend-deployment.yaml         # Next.js frontend
│   ├── frontend-service.yaml
│   ├── signaling-deployment.yaml        # Node.js backend & signaling
│   ├── service.yaml                     # Backend service
│   ├── media-deployment.yaml            # Mediasoup WebRTC SFU engine
│   ├── recorder-deployment.yaml         # Headless Chromium recording bot
│   ├── streaming-deployment.yaml        # RTMP live streaming worker
│   ├── redis.yaml                       # State sync & Pub/Sub
│   └── ingress.yaml                     # Ingress with sticky sessions
├── gateway/                             # Cilium Gateway API + Let's Encrypt TLS (Cloudflare DNS-01)
│   ├── README.md                        # Detailed Gateway & TLS architecture + QA guide
│   ├── base/                            # Shared Gateway, HTTPRoutes, ClusterIssuer & Certificate
│   └── overlays/
│       ├── prod/                        # Production TLS & hostnames (meetingapi.konn3ct.com, meet.konn3ct.com)
│       └── test/                        # Test/Staging TLS & hostnames (meetingapi.konn3ct.net, meet.konn3ct.net)
└── overlays/
    ├── test/                            # DigitalOcean Staging / Test (1-node cluster)
    │   ├── kustomization.yaml
    │   └── patch-test-resources.yaml
    ├── prod/                            # DigitalOcean Production (Multi-node HA with HPA)
    │   ├── kustomization.yaml
    │   ├── patch-prod-resources.yaml
    │   ├── media-hpa.yaml               # Auto-scaler for media pods
    │   └── signaling-hpa.yaml           # Auto-scaler for signaling pods
    └── 1gov/                            # On-Premise / Dedicated Bare-Metal Cluster
        ├── kustomization.yaml
        ├── patch-resources.yaml         # Resource limits, node pinning & secrets
        ├── patch-ingress.yaml           # Ingress routing & SSL certificates
        ├── cluster-issuer.yaml          # cert-manager Let's Encrypt
        ├── postgres.yaml                # PostgreSQL with permanent hostPath storage
        └── minio.yaml                   # In-cluster S3 object storage (MinIO)
```

---

## Environment Overlays

### 1. 1gov On-Premise / Bare-Metal Overlay (`k8s/overlays/1gov`)
Designed for standalone on-premise infrastructure with dedicated worker compute separation:

* **Node Topology & Scheduling:**
  * **`ubuntu20` (Core Node):** Runs all core platform services (`conn3ct-signaling`, `conn3ct-frontend`, `conn3ct-media`, `postgres`, `redis`, `minio`).
  * **`recorder-worker-213` (Dedicated Compute Node):** Dedicated worker isolated with `role: recorder` node-selector and `dedicated=recorder:NoSchedule` taint to protect core services from heavy Chromium & FFmpeg CPU spikes.
* **Persistent Storage Architecture (`hostPath`):**
  * **PostgreSQL:** Persists directly to `/var/lib/postgres-data` on host NVMe drive.
  * **MinIO S3:** Persists object storage directly to `/var/lib/minio-data`.
  * **Redis:** Configured with AOF (Append-Only File) disk persistence to `/var/lib/redis-data` (`--appendonly yes`, `--appendfsync everysec`).
* **High Availability & Resilience:**
  * **Frontend:** Scaled to **2 replicas** with `RollingUpdate` (`maxUnavailable: 0`) for zero-downtime deployments.
  * **Redis:** Scaled to **2 CPU cores / 4 GB RAM** (with 3GB LRU cache) capable of powering 50+ concurrent rooms and 5,000+ simultaneous participants.
  * **Postgres & Redis Strategy:** Configured with `strategy: Recreate` to guarantee single-writer disk lock safety.
* **Object Storage / MinIO Public Routing:**
  * Uses internal endpoint `http://minio-service:9000` for container uploads and translates to `PUBLIC_STORAGE_URL: https://meetingstorage.1gov.ng` for external browser playback.

---

### 2. Test / Staging Overlay (`k8s/overlays/test`)
* **Target Node:** 1 Droplet (4 vCPU, 8 GB RAM, 50 GB Disk) on DigitalOcean.
* **Scale:** Replicas set to `1` for all services.
* **Storage:** Connects to DigitalOcean Spaces for recording storage.

---

### 3. Production Overlay (`k8s/overlays/prod`)
* **Target Architecture:** Multi-Node High Availability (HA) on DigitalOcean Kubernetes (DOKS).
* **Scale & Autoscaling:** Replicas scaled via `HorizontalPodAutoscaler` (HPA) for signaling and media routers.
* **Storage:** DigitalOcean Spaces (S3-compatible).

---

## Deployment Commands

### Deploy to 1gov (On-Premise Master Server)
```bash
# 1. Ensure storage permissions exist
sudo mkdir -p /var/lib/postgres-data /var/lib/minio-data /var/lib/redis-data
sudo chmod 700 /var/lib/postgres-data
sudo chmod 777 /var/lib/redis-data /var/lib/minio-data

# 2. Apply manifests
kubectl apply -k k8s/overlays/1gov

# 3. Rollout restart if updating container images
kubectl rollout restart deployment conn3ct-signaling conn3ct-frontend conn3ct-media conn3ct-recorder redis
```

### Deploy to Test / Staging
```bash
kubectl apply -k k8s/overlays/test
```

### Deploy to Production
```bash
kubectl apply -k k8s/overlays/prod
```

---

## HTTPS / Port 443 Gateway & TLS Setup (`k8s/gateway`)

> [!WARNING]
> **MANDATORY ONE-TIME CLUSTER PREREQUISITE BEFORE APPLYING GATEWAY / TLS MANIFESTS**
>
> Do **not** run `kubectl apply -k k8s/gateway/overlays/prod` (or `test`) before installing **`cert-manager`** and creating the **`cloudflare-dns-api-token`** Secret in the cluster.
>
> - By security governance design, the Cloudflare DNS API token is **not** stored in Git or GitHub Actions, and `cert-manager` CRDs (`Certificate`, `ClusterIssuer`) must be registered in Kubernetes first.
> - If you run `kubectl apply -k k8s/gateway/overlays/prod` before completing Step 1 and Step 2 below, Kubernetes will fail with:
>   `no matches for kind "Certificate" in version "cert-manager.io/v1" — ensure CRDs are installed first`
> - In CI/CD (`.github/workflows/deploy.yml`), the workflow automatically checks `kubectl get crd certificates.cert-manager.io` and **skips** applying `k8s/gateway/overlays/{prod,test}` until Step 1 and Step 2 have been executed once on the target cluster.

### Environment Hostname Mapping

| Environment | Cluster | Overlay Path | Backend Hostname | Frontend Hostname |
| :--- | :--- | :--- | :--- | :--- |
| **Production (`prod`)** | `k8s-1-37-2-do-0-lon1-prod` | `k8s/gateway/overlays/prod` | `meetingapi.konn3ct.com` | `meet.konn3ct.com` |
| **Test / Staging (`main`)** | `k8s-1-36-0-do-2-lon1-178281stag` | `k8s/gateway/overlays/test` | `meetingapi.konn3ct.net` | `meet.konn3ct.net` |

---

### Step-by-Step Setup Instructions (Run Once Per Cluster)

#### Step 1: Install `cert-manager` (`v1.17.1`) and Wait for CRDs & Webhook
Run this against your target Kubernetes cluster (`prod` or `test`) so the `Certificate` and `ClusterIssuer` CRDs are registered:

```powershell
# 1. Install pinned cert-manager v1.17.1
kubectl apply -f https://github.com/cert-manager/cert-manager/releases/download/v1.17.1/cert-manager.yaml

# 2. Wait for all 3 cert-manager deployments to become Ready before proceeding
kubectl rollout status deployment/cert-manager -n cert-manager --timeout=120s
kubectl rollout status deployment/cert-manager-cainjector -n cert-manager --timeout=120s
kubectl rollout status deployment/cert-manager-webhook -n cert-manager --timeout=120s
```

#### Step 2: Create the Scoped Cloudflare DNS API Token Secret
1. In the **Cloudflare Dashboard**, go to **My Profile → API Tokens → Create Token → Create Custom Token**:
   - **Permissions:**
     - `Zone` → `DNS` → `Edit`
     - `Zone` → `Zone` → `Read`
   - **Zone Resources:** `Include` → `Specific zone` → `konn3ct.net`
2. Create the `cloudflare-dns-api-token` Secret in the `cert-manager` namespace:

**PowerShell:**
```powershell
$CF_TOKEN = Read-Host -Prompt "Enter Cloudflare DNS API Token" -AsSecureString
$CF_TOKEN_PLAIN = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($CF_TOKEN))

kubectl create secret generic cloudflare-dns-api-token `
  --namespace=cert-manager `
  --from-literal=api-token="$CF_TOKEN_PLAIN" `
  --dry-run=client -o yaml | kubectl apply -f -

Remove-Variable CF_TOKEN, CF_TOKEN_PLAIN
```

**Bash / Linux:**
```bash
read -rsp "Enter Cloudflare DNS API Token: " CF_TOKEN_PLAIN && echo
kubectl create secret generic cloudflare-dns-api-token \
  --namespace=cert-manager \
  --from-literal=api-token="$CF_TOKEN_PLAIN" \
  --dry-run=client -o yaml | kubectl apply -f -
unset CF_TOKEN_PLAIN
```

#### Step 3: Apply the Gateway & TLS Overlay
Once Step 1 and Step 2 are complete, apply the environment overlay (subsequent GitHub Actions deployments will also apply this idempotently on every push):

```powershell
# For Production:
kubectl apply -k k8s/gateway/overlays/prod

# For Test / Staging:
kubectl apply -k k8s/gateway/overlays/test
```

#### Step 4: Verify Certificate Issuance & Gateway LoadBalancer IP
```powershell
# 1. Confirm ClusterIssuer is Ready
kubectl get clusterissuer letsencrypt-cloudflare

# 2. Watch Certificate DNS-01 validation until READY = True (typically 60-120s)
kubectl get certificate konn3ct-edge-certificate -n default -w

# 3. Inspect active ACME DNS-01 challenges if troubleshooting
kubectl get challenges -n default

# 4. Get the external LoadBalancer IP provisioned for the Cilium Gateway
kubectl get gateway konn3ct-gateway -n default
kubectl get svc -n default -l gateway.networking.k8s.io/gateway-name=konn3ct-gateway
```

#### Step 5: Point Cloudflare DNS & Enable `Full (strict)` TLS
1. Update the Cloudflare `A` records for the environment (`konn3ctedge.konn3ct.net` & `edge.konn3ct.net` for Prod, or `konn3ctedge-test.konn3ct.net` & `edge-test.konn3ct.net` for Test) to `<GATEWAY_LB_IP>` (**Proxied / Orange Cloud enabled**).
2. In Cloudflare **SSL/TLS → Overview** (or via a Hostname Configuration Rule), set encryption mode to **Full (strict)**.

---

### Cloudflare Origin Protection & DigitalOcean LoadBalancer Firewall (`k8s/gateway/base/gateway.yaml`)

> [!IMPORTANT]
> **Direct-Origin Bypass Protection Is Enforced by Default**
>
> - Both `conn3ct-backend-service` (`k8s/base/service.yaml`) and `conn3ct-frontend` (`k8s/base/frontend-service.yaml`) are `type: ClusterIP`. The Cilium Gateway (`Gateway/konn3ct-gateway`) is the **only** external `LoadBalancer` entry point.
> - `k8s/gateway/base/gateway.yaml` restricts the DigitalOcean LoadBalancer firewall to **Cloudflare's 15 published IPv4 CIDR ranges** via `spec.infrastructure.annotations["service.beta.kubernetes.io/do-loadbalancer-allow-rules"]`.
> - **Why `Gateway.spec.infrastructure.annotations` is used instead of patching `Service.spec.loadBalancerSourceRanges`:** `cilium-operator-generic` owns the generated `Service/cilium-gateway-konn3ct-gateway` (`ownerReferences: [Gateway/konn3ct-gateway]`) and immediately reconciles manual edits to `Service.spec.loadBalancerSourceRanges` back to `nil`. Declaring `service.beta.kubernetes.io/do-loadbalancer-allow-rules` under `Gateway.spec.infrastructure.annotations` causes Cilium to propagate and preserve the annotation on `Service/cilium-gateway-konn3ct-gateway`, which `digitalocean-cloud-controller-manager` enforces in the DigitalOcean LoadBalancer firewall.

#### 1. Verify All 3 Firewall Layers & Direct-Origin Block
```powershell
# Layer 1 — Gateway infrastructure annotation
kubectl get gateway konn3ct-gateway -n default -o jsonpath='{.spec.infrastructure.annotations}'

# Layer 2 — Cilium-generated Service annotations
kubectl get svc cilium-gateway-konn3ct-gateway -n default -o jsonpath='{.metadata.annotations}'

# Layer 3 — DigitalOcean LoadBalancer active firewall rules (replace <DO_LB_ID> with LB UUID)
$lbId = kubectl get svc cilium-gateway-konn3ct-gateway -n default -o jsonpath='{.metadata.annotations.kubernetes\.digitalocean\.com/load-balancer-id}'
doctl compute load-balancer get $lbId -o json | ConvertFrom-Json | Select-Object ip,status,firewall | ConvertTo-Json -Depth 5

# Verify Cloudflare-proxied HTTPS routes return 200
curl.exe --max-time 15 -sS -o NUL -w "Backend: %{http_code}`n" https://konn3ctedge.konn3ct.net/health
curl.exe --max-time 15 -sS -o NUL -w "Frontend: %{http_code}`n" https://edge.konn3ct.net/join/meeting

# Verify direct-origin bypass (outside Cloudflare) times out / is blocked (000)
$lbIp = kubectl get gateway konn3ct-gateway -n default -o jsonpath='{.status.addresses[0].value}'
curl.exe --connect-timeout 5 --max-time 10 --resolve "konn3ctedge.konn3ct.net:443:$lbIp" -sS -o NUL -w "Direct origin: %{http_code}`n" https://konn3ctedge.konn3ct.net/health
```

#### 2. Refreshing Cloudflare IPv4 Ranges or Temporarily Rolling Back Origin Restriction
- **Automated CI/CD Refresh (`.github/workflows/deploy.yml`):** On every `prod` or `main` (`test`) deployment, GitHub Actions fetches `https://www.cloudflare.com/ips-v4`, validates that at least 10 well-formed IPv4 CIDRs are returned, and injects the live `cidr:...` allowlist into `k8s/gateway/base/gateway.yaml` before running `kubectl apply -k k8s/gateway/overlays/{prod,test}` (falling back to the committed 15-CIDR baseline if Cloudflare's endpoint is unreachable).
- **Manual Refresh of Cloudflare IPv4 CIDRs:**
  ```powershell
  $cfRanges = @((Invoke-RestMethod "https://www.cloudflare.com/ips-v4") -split '\s+') | Where-Object { $_ -match '^\d{1,3}(\.\d{1,3}){3}/\d+$' }
  $allowRules = ($cfRanges | ForEach-Object { "cidr:$_" }) -join ","
  # Update spec.infrastructure.annotations["service.beta.kubernetes.io/do-loadbalancer-allow-rules"] in k8s/gateway/base/gateway.yaml and re-apply:
  kubectl apply -k k8s/gateway/overlays/prod
  ```
- **Emergency Rollback (Temporarily Allow Direct-Origin Access for Pre-DNS Testing or Troubleshooting):**
  ```powershell
  $rollback = '{"spec":{"infrastructure":{"annotations":{"service.beta.kubernetes.io/do-loadbalancer-allow-rules":null}}}}'
  $rollback | Set-Content -Path "$env:TEMP\gateway-allowrules-rollback.json" -Encoding ascii
  kubectl patch gateway konn3ct-gateway -n default --type=merge --patch-file "$env:TEMP\gateway-allowrules-rollback.json"
  ```
  *(Re-run `kubectl apply -k k8s/gateway/overlays/prod` afterwards to restore the Cloudflare-only firewall restriction.)*

---

## Registry Authentication (`regcred`)

If worker nodes require pulling private container images from DigitalOcean Registry:
```bash
kubectl create secret docker-registry regcred \
  --docker-server=registry.digitalocean.com \
  --docker-username=unused \
  --docker-password=<DO_API_TOKEN> \
  --docker-email=odejinmisa@newwavesecosystem.com \
  --dry-run=client -o yaml | kubectl apply -f -

kubectl patch serviceaccount default -p '{"imagePullSecrets": [{"name": "regcred"}]}'
```
