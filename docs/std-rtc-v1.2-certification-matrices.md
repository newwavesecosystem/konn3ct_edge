# STD-RTC v1.2 Independent QA (GOV-006) Platform Certification Matrices

> Per STD-RTC v1.2 Section 1.5 & `RTC12-PQC-007`, **Web**, **Android**, and **iOS** each require separate Independent QA (GOV-006) sign-off recorded in **NEOS (Odoo 18)**. Passing Web does not certify mobile apps.

---

## 1. Platform Certification Matrix (0 / 3 Signed -> Target 3 / 3)

| Control Group | Evidence Command / Harness | Web (Desktop & Mobile Web) | Android (`konn3ct-mobile`) | iOS (`konn3ct-mobile`) |
|---|---|---|---|---|
| **RTC12-REC** Recording Continuity Manifest & Honest `Partial`/`Degraded` | `test/unit/recordingContinuity.test.ts` + `test/soak/n-recorder-chaos.ts` | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-AUD** Silent-Failure Watchdog, 6-Domain Discriminator & Resume Audio | `frontend/lib/__tests__/audio-fault-discriminator.test.ts` + live tab switch | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-BG** Background Tab (5/15/30/60m) & Mobile Lifecycle (FGS / `AVAudioSession`) | `frontend/e2e/background-tab-audio-soak.spec.ts` + lock/call/BT tests | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-ADP** Asymmetric 18s Upgrade Dwell & CPU/Thermal Ingestion | `scripts/netem-lab/apply-netem.sh` (ANP-01..ANP-06) | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-VID** Screen Share `detail`/`motion`, Frozen-Frame Badge, Tile Cap | Live ANP-03/04 screen share + low-end device matrix | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-DATA** Measured Media MB (Live & Post-Meeting) | `frontend/lib/__tests__/session-data-tracker.test.ts` + 30m metered run | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-CON** Truthful Connected Badge + Multi-Region TURN (NG/KE) | `scripts/turn-regional-benchmark.ts` + ANP-06 UDP-block TURN/TLS | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-LONG** 2h Release Soak & 6–8h Milestone Soak (>4h token refresh) | `test/soak/rtc-soak-runner.ts` (`SOAK_DURATION_MINUTES=120` / `480`) | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-OBS** Unified `scid_*` Correlation ID & Quality Cockpit | End-to-end trace Laravel -> Join -> SFU -> TURN -> Recorder | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |
| **RTC12-SEC** PII Scrubbing, 14–30d Retention & AI Coverage Disclaimers | `test/unit/piiScrubberAndRetention.test.ts` + `aiTruthfulnessDisclaimer.test.ts` | [ ] Pending GOV-006 | [ ] Pending GOV-006 | [ ] Pending GOV-006 |

---

## 2. Real UDP/RTP Network Lab Execution (`ANP-01` to `ANP-06`)

Run on a Linux impairment host or router bridging test devices:
```bash
sudo ./scripts/netem-lab/apply-netem.sh eth0 ANP-01  # Clean 4G baseline
sudo ./scripts/netem-lab/apply-netem.sh eth0 ANP-02  # Congested Urban 4G
sudo ./scripts/netem-lab/apply-netem.sh eth0 ANP-03  # Constrained 3G
sudo ./scripts/netem-lab/apply-netem.sh eth0 ANP-04  # Severe Rural Edge (audio survival)
sudo ./scripts/netem-lab/apply-netem.sh eth0 ANP-05  # High-Jitter Satellite
sudo ./scripts/netem-lab/apply-netem.sh eth0 ANP-06  # Enterprise Firewall (UDP blocked -> TURN/TLS 443)
sudo ./scripts/netem-lab/apply-netem.sh eth0 clear   # Restore clean network
```

---

## 3. T14 Same-Condition Competitor Benchmark Template

Do not make public comparative superiority claims ("outperforms Zoom/Teams") until GOV-006 records signed same-condition T14 runs across `ANP-02`, `ANP-03`, `ANP-04`, and `ANP-06`:

| Persona | Metric | Konn3ct (STD-RTC v1.2) | Competitor A | Competitor B | NEOS Evidence Link |
|---|---|---|---|---|---|
| ANP-03 (350 kbps / 6% loss) | Audio Continuity (%) | _TBD_ | _TBD_ | _TBD_ | _NEOS URL_ |
| ANP-04 (120 kbps / 12% loss) | Audio Continuity (%) | _TBD_ | _TBD_ | _TBD_ | _NEOS URL_ |
| ANP-04 (120 kbps / 12% loss) | Measured Data (MB / 30m) | _TBD_ | _TBD_ | _TBD_ | _NEOS URL_ |
| ANP-06 (UDP Blocked) | Time-to-Audio (ms) | _TBD_ | _TBD_ | _TBD_ | _NEOS URL_ |
