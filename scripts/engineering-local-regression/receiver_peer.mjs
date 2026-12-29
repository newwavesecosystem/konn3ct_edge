/* global process, console, setTimeout, document, getComputedStyle */
import { chromium } from 'playwright';
import fs from 'fs';

const BASE_URL = process.env.TARGET_URL || 'http://localhost:3001';
const ROOM_SLUG = process.env.ROOM_SLUG || 'f2c4ced9';
const WORK_DIR = process.env.WORK_DIR || '/work';
const SIGNAL_FILE = `${WORK_DIR}/sender_cmd.txt`;
const ACK_FILE = `${WORK_DIR}/sender_ack.txt`;
const DURATIONS = (process.env.BLACKOUT_DURATIONS || '5,15,20').split(',').map(Number).filter(Boolean);

function writeSignal(cmd) {
  const tmp = `${SIGNAL_FILE}.tmp`;
  fs.writeFileSync(tmp, cmd);
  fs.renameSync(tmp, SIGNAL_FILE);
}

async function waitForAck(expected, timeoutMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (fs.existsSync(ACK_FILE) && fs.readFileSync(ACK_FILE, 'utf8').trim() === expected) return true;
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timeout waiting for sender ack=${expected}`);
}

async function inspectReceiver(page) {
  return await page.evaluate(async () => {
    const videos = Array.from(document.querySelectorAll('video'));
    const results = [];
    for (const v of videos) {
      const track = v.srcObject?.getVideoTracks?.()?.[0];
      const isVisible = v.offsetWidth > 0 && v.offsetHeight > 0 && getComputedStyle(v).opacity !== '0';
      const w = v.videoWidth || 0;
      const h = v.videoHeight || 0;
      let mad = null;
      if (isVisible && w > 0 && h > 0 && v.readyState >= 2) {
        const c = document.createElement('canvas'); c.width = 64; c.height = 48;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(v, 0, 0, 64, 48);
          const f1 = ctx.getImageData(0, 0, 64, 48).data;
          await new Promise((r) => setTimeout(r, 350));
          ctx.drawImage(v, 0, 0, 64, 48);
          const f2 = ctx.getImageData(0, 0, 64, 48).data;
          let diff = 0;
          for (let i = 0; i < f1.length; i += 4) diff += Math.abs(f1[i]-f2[i]) + Math.abs(f1[i+1]-f2[i+1]) + Math.abs(f1[i+2]-f2[i+2]);
          mad = Number((diff / (64 * 48 * 3)).toFixed(3));
        }
      }
      results.push({
        pid: v.getAttribute('data-participant-id'),
        w, h, readyState: v.readyState, paused: v.paused,
        ct: Number(v.currentTime.toFixed(2)),
        trackState: track?.readyState || 'none',
        trackMuted: track?.muted ?? null,
        trackEnabled: track?.enabled ?? null,
        isVisible, mad,
      });
    }
    const bannerEl = document.querySelector('[data-testid="weak-connection-banner"]');
    const badgeEl = document.querySelector('[data-testid="webrtc-connection-badge"]');
    return {
      videos: results,
      bannerVisible: !!bannerEl,
      bannerText: bannerEl?.textContent?.trim() || null,
      connectionBadge: badgeEl?.textContent?.trim() || null,
    };
  });
}

async function waitForRemoteMoving(page, selfPid, timeoutMs = 40000) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < timeoutMs) {
    last = await inspectReceiver(page);
    const remote = last.videos.filter(
      (v) => v.pid !== selfPid && v.isVisible && v.w > 80 && v.h > 60 && v.trackState === 'live' && v.mad !== null && v.mad > 0.2
    );
    if (remote.length >= 1) {
      return { ok: true, elapsedMs: Date.now() - start, remote: remote[0], snapshot: last };
    }
    await page.waitForTimeout(1000);
  }
  return { ok: false, elapsedMs: Date.now() - start, remote: null, snapshot: last };
}

async function main() {
  fs.mkdirSync(`${WORK_DIR}/receiver_telemetry`, { recursive: true });
  fs.mkdirSync(`${WORK_DIR}/screenshots`, { recursive: true });
  await waitForAck('READY', 90000);

  const events = [];
  const results = [];
  const browser = await chromium.launch({
    headless: true,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      '--no-sandbox',
      '--disable-dev-shm-usage',
      '--autoplay-policy=no-user-gesture-required',
      `--unsafely-treat-insecure-origin-as-secure=${BASE_URL}`,
    ],
  });
  const context = await browser.newContext({ permissions: ['camera', 'microphone'], ignoreHTTPSErrors: true });
  const page = await context.newPage();
  page.on('console', (m) => {
    const t = m.text();
    if (/WebRTC|republish|consume|ADAPTATION|participant_tile_video|keyframe|stalled|black/i.test(t)) {
      events.push({ ts: new Date().toISOString(), type: m.type(), msg: t.slice(0, 240) });
    }
  });

  try {
    const qs = `name=${encodeURIComponent('Receiver QA')}&role=attendee&camera=true&mic=true`;
    await page.goto(`${BASE_URL}/meeting/${ROOM_SLUG}?${qs}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const camBtn = page.locator('button[title="Camera on"], button[title="Camera off"]').first();
    await camBtn.waitFor({ state: 'visible', timeout: 30000 });
    if ((await camBtn.getAttribute('title')) === 'Camera on') {
      await camBtn.click();
      await page.locator('button[title="Camera off"]').first().waitFor({ state: 'visible', timeout: 10000 });
    }
    await page.waitForTimeout(2500);

    const initSnap = await inspectReceiver(page);
    const selfVideo = initSnap.videos.find((v) => v.w === 640 && v.h === 360) || initSnap.videos[0];
    const selfPid = selfVideo?.pid || '';

    // PRE-01..PRE-15 Mandatory Baseline Gate
    const base = await waitForRemoteMoving(page, selfPid, 25000);
    await page.screenshot({ path: `${WORK_DIR}/screenshots/receiver_baseline.png` });
    const basePass = base.ok && !base.snapshot.bannerVisible;
    results.push({
      id: 'ENG-RTC-001',
      name: 'PRE-01..15 Baseline Moving Remote Video',
      verdict: basePass ? 'PASS' : 'BLOCKED_DEPENDENCY',
      elapsedMs: base.elapsedMs,
      detail: base.remote ? `${base.remote.w}x${base.remote.h} mad=${base.remote.mad} badge=${base.snapshot.connectionBadge}` : 'REMOTE_MISSING',
    });

    if (basePass) {
      for (const sec of DURATIONS) {
        const id = `drop_${sec}s_${Date.now()}`;
        writeSignal(`BLACKOUT:${sec}:${id}`);
        await waitForAck(`DONE:${id}`, (sec + 30) * 1000);
        const rec = await waitForRemoteMoving(page, selfPid, 40000);
        await page.screenshot({ path: `${WORK_DIR}/screenshots/receiver_after_${sec}s.png` });
        results.push({
          id: `ENG-RTC-NET-${sec}S`,
          name: `Sender-Only ${sec}s Blackout Recovery`,
          verdict: rec.ok ? 'PASS' : 'APP_DEFECT',
          elapsedMs: rec.elapsedMs,
          detail: rec.remote ? `${rec.remote.w}x${rec.remote.h} mad=${rec.remote.mad} banner=${rec.snapshot.bannerVisible}` : 'RECOVERY_TIMEOUT',
        });
        await page.waitForTimeout(2000);
      }

      // ENG-RTC-021 / Privacy Check
      const offId = `camoff_${Date.now()}`;
      writeSignal(`CAM_OFF:${offId}`);
      await waitForAck(`DONE:${offId}`, 20000);
      await page.waitForTimeout(2000);
      const offSnap = await inspectReceiver(page);
      await page.screenshot({ path: `${WORK_DIR}/screenshots/receiver_cam_off_privacy.png` });
      const visibleRemoteOff = offSnap.videos.filter((v) => v.pid !== selfPid && v.isVisible).length;
      results.push({
        id: 'ENG-RTC-021-OFF',
        name: 'Intentional Sender Camera OFF Privacy',
        verdict: visibleRemoteOff === 0 ? 'PASS' : 'APP_DEFECT',
        elapsedMs: 2000,
        detail: `visibleRemoteVideos=${visibleRemoteOff}`,
      });

      const onId = `camon_${Date.now()}`;
      writeSignal(`CAM_ON:${onId}`);
      await waitForAck(`DONE:${onId}`, 20000);
      const onRec = await waitForRemoteMoving(page, selfPid, 25000);
      await page.screenshot({ path: `${WORK_DIR}/screenshots/receiver_cam_on_restore.png` });
      results.push({
        id: 'ENG-RTC-021-ON',
        name: 'Intentional Sender Camera ON Restore',
        verdict: onRec.ok ? 'PASS' : 'APP_DEFECT',
        elapsedMs: onRec.elapsedMs,
        detail: onRec.remote ? `${onRec.remote.w}x${onRec.remote.h} mad=${onRec.remote.mad}` : 'RESTORE_TIMEOUT',
      });
    }
  } finally {
    writeSignal('EXIT');
    fs.writeFileSync(`${WORK_DIR}/receiver_telemetry/receiver_events.json`, JSON.stringify({ eventCount: events.length, events }, null, 2));
    fs.writeFileSync(`${WORK_DIR}/test_results.json`, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
    await context.close();
    await browser.close();
  }

  console.table(results);
  process.exit(results.every((r) => r.verdict === 'PASS') ? 0 : 1);
}

main().catch((e) => {
  try { writeSignal('EXIT'); } catch { /* ignore */ }
  console.error(e);
  process.exit(1);
});
