/* global process, console */
import { chromium } from 'playwright';
import { execSync } from 'child_process';
import fs from 'fs';

const BASE_URL = process.env.TARGET_URL || 'http://localhost:3001';
const ROOM_SLUG = process.env.ROOM_SLUG || 'f2c4ced9';
const IFACE = process.env.NETEM_IFACE || 'eth0';
const WORK_DIR = process.env.WORK_DIR || '/work';
const SIGNAL_FILE = `${WORK_DIR}/sender_cmd.txt`;
const ACK_FILE = `${WORK_DIR}/sender_ack.txt`;
const TELEMETRY_FILE = `${WORK_DIR}/sender_telemetry/sender_events.json`;

function runCmd(cmd) {
  try { execSync(cmd, { stdio: 'pipe' }); return true; } catch { return false; }
}
function setBlackout(on) {
  if (on) {
    runCmd(`iptables -A OUTPUT -o ${IFACE} -j DROP`);
    runCmd(`iptables -A INPUT -i ${IFACE} -j DROP`);
  } else {
    runCmd(`iptables -F OUTPUT`);
    runCmd(`iptables -F INPUT`);
  }
}

async function main() {
  fs.mkdirSync(`${WORK_DIR}/sender_telemetry`, { recursive: true });
  fs.mkdirSync(`${WORK_DIR}/screenshots`, { recursive: true });
  setBlackout(false);
  try { fs.unlinkSync(SIGNAL_FILE); } catch { /* ignore */ }
  try { fs.unlinkSync(ACK_FILE); } catch { /* ignore */ }

  const events = [];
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
    if (/WebRTC|republish|restart|ADAPTATION|camera|ICE State/i.test(t)) {
      events.push({ ts: new Date().toISOString(), type: m.type(), msg: t.slice(0, 240) });
    }
  });

  const qs = `name=${encodeURIComponent('Sender QA')}&role=host&camera=true&mic=true`;
  await page.goto(`${BASE_URL}/meeting/${ROOM_SLUG}?${qs}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  const camBtn = page.locator('button[title="Camera on"], button[title="Camera off"]').first();
  await camBtn.waitFor({ state: 'visible', timeout: 30000 });
  if ((await camBtn.getAttribute('title')) === 'Camera on') {
    await camBtn.click();
    await page.locator('button[title="Camera off"]').first().waitFor({ state: 'visible', timeout: 10000 });
  }
  await page.screenshot({ path: `${WORK_DIR}/screenshots/sender_baseline.png` });
  fs.writeFileSync(ACK_FILE, 'READY');

  let lastCmd = '';
  while (true) {
    await page.waitForTimeout(300);
    if (!fs.existsSync(SIGNAL_FILE)) continue;
    const cmd = fs.readFileSync(SIGNAL_FILE, 'utf8').trim();
    if (!cmd || cmd === lastCmd) continue;
    lastCmd = cmd;
    if (cmd === 'EXIT') break;
    if (cmd.startsWith('BLACKOUT:')) {
      const [, secStr, id] = cmd.split(':');
      const sec = Number(secStr);
      events.push({ ts: new Date().toISOString(), type: 'net', msg: `BLACKOUT_START ${sec}s (${id})` });
      setBlackout(true);
      await page.waitForTimeout(sec * 1000);
      setBlackout(false);
      events.push({ ts: new Date().toISOString(), type: 'net', msg: `BLACKOUT_END ${sec}s (${id})` });
      fs.writeFileSync(ACK_FILE, `DONE:${id}`);
    } else if (cmd.startsWith('CAM_OFF:')) {
      const id = cmd.split(':')[1];
      const offBtn = page.locator('button[title="Camera off"]').first();
      if (await offBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await offBtn.click();
        await page.locator('button[title="Camera on"]').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      }
      fs.writeFileSync(ACK_FILE, `DONE:${id}`);
    } else if (cmd.startsWith('CAM_ON:')) {
      const id = cmd.split(':')[1];
      const onBtn = page.locator('button[title="Camera on"]').first();
      if (await onBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
        await onBtn.click();
        await page.locator('button[title="Camera off"]').first().waitFor({ state: 'visible', timeout: 10000 }).catch(() => {});
      }
      fs.writeFileSync(ACK_FILE, `DONE:${id}`);
    }
  }

  setBlackout(false);
  fs.writeFileSync(TELEMETRY_FILE, JSON.stringify({ eventCount: events.length, events }, null, 2));
  await context.close();
  await browser.close();
}

main().catch((e) => { setBlackout(false); console.error(e); process.exit(1); });
