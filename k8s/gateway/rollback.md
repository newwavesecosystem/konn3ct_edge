# DNS Cutover, Cloudflare Full (Strict) Transition & Rollback Procedure

> **Core Principle:** Existing `conn3ct-backend-service` and `conn3ct-frontend` DigitalOcean Load Balancers remain untouched (`type: LoadBalancer`) throughout Phases B, C, D, and E so that any issue can be rolled back in under 60 seconds via Cloudflare DNS/SSL settings alone.

---

## 1. Pre-Cutover Checklist (Must All Be Green Before Phase E)

- [ ] `kubectl get certificate konn3ct-edge-certificate -n default` shows `READY = True`.
- [ ] `kubectl get gateway konn3ct-gateway -n default` shows `PROGRAMMED = True` with external `<GATEWAY_LB_IP>`.
- [ ] Direct-origin HTTPS checks (`curl --resolve` to `<GATEWAY_LB_IP>:443`) return HTTP 200 with a valid Let's Encrypt certificate chain for both `konn3ctedge.konn3ct.net` and `edge.konn3ct.net`.
- [ ] Multi-pod WebSocket signaling, pod-restart session resumption, and 15+ minute WebSocket duration tests have passed against `<GATEWAY_LB_IP>:443`.
- [ ] Old Load Balancer IPs are recorded below for instant rollback:
  - `OLD_FRONTEND_LB_IP`: `<record current edge.konn3ct.net (prod) or edge-test.konn3ct.net (test) A record IP before cutover>`
  - `OLD_BACKEND_LB_IP`: `<record current konn3ctedge.konn3ct.net (prod) or konn3ctedge-test.konn3ct.net (test) A record IP before cutover>`
  - `NEW_GATEWAY_LB_IP`: `<record konn3ct-gateway external IP>`

---

## 2. Phase E — Controlled Cutover Procedure

### Step 1: Lower DNS TTL & Configure Cloudflare Origin SSL Rule
1. In Cloudflare DNS (`konn3ct.net`), confirm both `edge.konn3ct.net` and `konn3ctedge.konn3ct.net` are **Proxied (Orange Cloud)** (TTL is Automatic / 300s).
2. To avoid breaking other subdomains on `konn3ct.net` if the zone-wide SSL mode is currently `Flexible`, create a **Cloudflare Configuration Rule** (or Origin Rule) scoped specifically to `(http.host eq "edge.konn3ct.net" or http.host eq "konn3ctedge.konn3ct.net")`:
   - Prepare (do not enable yet) SSL/TLS encryption mode: **Full (Strict)**.

### Step 2: Atomic Cutover to `konn3ct-gateway`
1. Update the Cloudflare `A` record for `konn3ctedge.konn3ct.net` from `<OLD_BACKEND_LB_IP>` to `<NEW_GATEWAY_LB_IP>`.
2. Update the Cloudflare `A` record for `edge.konn3ct.net` from `<OLD_FRONTEND_LB_IP>` to `<NEW_GATEWAY_LB_IP>`.
3. Immediately switch Cloudflare SSL/TLS mode for `edge.konn3ct.net` and `konn3ctedge.konn3ct.net` from **Flexible** (HTTP port 80 to origin) to **Full (Strict)** (HTTPS port 443 to origin with verified Let's Encrypt certificate).
   - *Note:* Because `konn3ct-gateway` also listens on HTTP port 80 (`listener: http`), there is zero connection drop during the few seconds between updating the `A` record and activating `Full (Strict)`.

### Step 3: Post-Cutover Live Verification
1. Verify `https://edge.konn3ct.net` loads in a browser with valid TLS.
2. Verify `https://konn3ctedge.konn3ct.net/health` returns `200 OK`.
3. Join a live test meeting, test microphone/camera/screen share, test chat/polls, and test starting/stopping a recording.
4. Verify Paystack webhook delivery and external API authentication (`X-API-Key`).

---

## 3. Immediate Rollback Procedures

### Scenario A: Rollback During Phase E (After Cloudflare DNS / SSL Change)
**Recovery Time Objective (RTO): < 60 seconds**
Because the original `conn3ct-frontend` and `conn3ct-backend-service` Load Balancers are still running untouched on port 80:
1. In Cloudflare SSL/TLS, revert the SSL mode for `edge.konn3ct.net` and `konn3ctedge.konn3ct.net` back to **Flexible**.
2. In Cloudflare DNS, revert the `A` records:
   - `edge.konn3ct.net` → `<OLD_FRONTEND_LB_IP>`
   - `konn3ctedge.konn3ct.net` → `<OLD_BACKEND_LB_IP>`
3. Traffic immediately resumes through the original Load Balancers with zero pod restarts required.

### Scenario B: Remove Parallel Gateway Resources in Kubernetes (If Needed After DNS Rollback)
Only after Cloudflare DNS is pointing back to `<OLD_FRONTEND_LB_IP>` and `<OLD_BACKEND_LB_IP>`:
```powershell
kubectl delete -f k8s/gateway/httproute-frontend.yaml
kubectl delete -f k8s/gateway/httproute-backend.yaml
kubectl delete -f k8s/gateway/gateway.yaml
```
*(This cleanly deprovisions the third DigitalOcean Load Balancer while leaving the certificate and existing Services intact.)*

---

## 4. Phase F — Infrastructure Consolidation (Only After Observation Window & Sign-Off)

Only after `konn3ct-gateway` has served production traffic cleanly in `Full (Strict)` mode through the agreed observation window and QA sign-off:
1. Change `type: LoadBalancer` to `type: ClusterIP` in [`k8s/base/service.yaml`](../base/service.yaml) and [`k8s/base/frontend-service.yaml`](../base/frontend-service.yaml).
2. Apply the updated Services, retiring the two legacy HTTP-only DigitalOcean Load Balancers.
