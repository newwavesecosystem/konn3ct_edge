import { ImageSegmenter, FilesetResolver } from '@mediapipe/tasks-vision';

export type GroupPhotoTemplateId =
  | 'auditorium'
  | 'summit'
  | 'party'
  | 'mosaic'
  | 'sage_studio';

export interface GroupPhotoTemplateMeta {
  id: GroupPhotoTemplateId;
  label: string;
  subtitle: string;
  description?: string;
  mode: 'cutout' | 'grid';
  badge?: string;
}

export const GROUP_PHOTO_TEMPLATES: GroupPhotoTemplateMeta[] = [
  {
    id: 'auditorium',
    label: 'Boardroom & Auditorium',
    subtitle: 'Together cutout mode with tiered rows & executive desk',
    description: 'Together cutout mode with tiered rows & executive desk',
    mode: 'cutout',
    badge: 'Popular',
  },
  {
    id: 'party',
    label: 'Party & Celebration',
    subtitle: 'Festive bokeh lounge with 3D confetti & celebration banner',
    description: 'Festive bokeh lounge with 3D confetti & celebration banner',
    mode: 'cutout',
    badge: 'Festive 🎉',
  },
  {
    id: 'summit',
    label: 'Summit Stage',
    subtitle: 'Standing conference stage with studio spotlights',
    description: 'Standing conference stage with studio spotlights',
    mode: 'cutout',
  },
  {
    id: 'sage_studio',
    label: 'Konn3ct Studio / Custom',
    subtitle: 'Clean Sage studio backdrop or upload your own custom banner',
    description: 'Clean Sage studio backdrop or upload your own custom banner',
    mode: 'cutout',
  },
  {
    id: 'mosaic',
    label: 'Branded Event Grid',
    subtitle: 'Framed HD mosaic grid with participant names & roles',
    description: 'Framed HD mosaic grid with participant names & roles',
    mode: 'grid',
  },
];

export type GroupPhotoAspectRatio = '16:9' | '1:1' | '4:5';

export type GroupPhotoNameTagMode = 'full' | 'first_name' | 'hidden';

export type ParticipantCutoutStyle = 'cutout' | 'oval' | 'avatar';

export type GroupPhotoPosePromptId = 'smile' | 'thumbs_up' | 'celebrate' | 'power_pose';

export interface GroupPhotoPosePrompt {
  id: GroupPhotoPosePromptId;
  emoji: string;
  label: string;
  instruction: string;
}

export const GROUP_PHOTO_POSE_PROMPTS: GroupPhotoPosePrompt[] = [
  {
    id: 'smile',
    emoji: '😊',
    label: 'Classic Smile',
    instruction: 'Look at your camera & give your warmest smile! 😊',
  },
  {
    id: 'thumbs_up',
    emoji: '👍',
    label: 'Thumbs Up',
    instruction: 'Give a big Thumbs Up to the camera! 👍',
  },
  {
    id: 'celebrate',
    emoji: '🎉',
    label: 'Wave & Celebrate',
    instruction: 'Raise your hands, wave & celebrate! 🎉🙌',
  },
  {
    id: 'power_pose',
    emoji: '💪',
    label: 'Executive Pose',
    instruction: 'Strike your sharpest confident executive pose! 💪✨',
  },
];

export const GROUP_PHOTO_ASPECT_RATIOS: {
  id: GroupPhotoAspectRatio;
  label: string;
  badge: string;
  width: number;
  height: number;
}[] = [
  { id: '16:9', label: '16:9 Widescreen', badge: 'HD 1080p', width: 1920, height: 1080 },
  { id: '1:1', label: '1:1 Square', badge: 'LinkedIn / IG', width: 1200, height: 1200 },
  { id: '4:5', label: '4:5 Portrait', badge: 'Mobile Feed', width: 1080, height: 1350 },
];

/**
 * Synthesizes a realistic multi-stage DSLR mechanical mirror-slap + focal-plane shutter sound
 * using the Web Audio API (zero external MP3 dependencies).
 */
export function playCameraShutterSound(): void {
  if (typeof window === 'undefined') return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;

    // 1. White noise buffer for crisp mechanical shutter curtain transient
    const bufferSize = Math.floor(ctx.sampleRate * 0.18);
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const output = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      output[i] = Math.random() * 2 - 1;
    }

    // First curtain + mirror flip up (t = 0.00s)
    const burst1 = ctx.createBufferSource();
    burst1.buffer = noiseBuffer;
    const filter1 = ctx.createBiquadFilter();
    filter1.type = 'bandpass';
    filter1.frequency.setValueAtTime(1850, now);
    filter1.Q.setValueAtTime(1.4, now);
    const gain1 = ctx.createGain();
    gain1.gain.setValueAtTime(0.001, now);
    gain1.gain.exponentialRampToValueAtTime(0.75, now + 0.004);
    gain1.gain.exponentialRampToValueAtTime(0.01, now + 0.042);
    burst1.connect(filter1);
    filter1.connect(gain1);
    gain1.connect(ctx.destination);
    burst1.start(now);
    burst1.stop(now + 0.048);

    // Metallic mechanism click (high-frequency transient at t = 0.002s)
    const metalOsc = ctx.createOscillator();
    metalOsc.type = 'triangle';
    metalOsc.frequency.setValueAtTime(3200, now);
    metalOsc.frequency.exponentialRampToValueAtTime(420, now + 0.022);
    const metalGain = ctx.createGain();
    metalGain.gain.setValueAtTime(0.32, now);
    metalGain.gain.exponentialRampToValueAtTime(0.001, now + 0.024);
    metalOsc.connect(metalGain);
    metalGain.connect(ctx.destination);
    metalOsc.start(now);
    metalOsc.stop(now + 0.026);

    // Second curtain + mirror return thud (t = 0.068s)
    const burst2 = ctx.createBufferSource();
    burst2.buffer = noiseBuffer;
    const filter2 = ctx.createBiquadFilter();
    filter2.type = 'bandpass';
    filter2.frequency.setValueAtTime(1350, now + 0.068);
    filter2.Q.setValueAtTime(1.8, now + 0.068);
    const gain2 = ctx.createGain();
    gain2.gain.setValueAtTime(0.001, now + 0.065);
    gain2.gain.exponentialRampToValueAtTime(0.58, now + 0.071);
    gain2.gain.exponentialRampToValueAtTime(0.008, now + 0.125);
    burst2.connect(filter2);
    filter2.connect(gain2);
    gain2.connect(ctx.destination);
    burst2.start(now + 0.065);
    burst2.stop(now + 0.13);

    // Low-end DSLR body resonance thump
    const bodyOsc = ctx.createOscillator();
    bodyOsc.type = 'sine';
    bodyOsc.frequency.setValueAtTime(190, now + 0.068);
    bodyOsc.frequency.exponentialRampToValueAtTime(55, now + 0.12);
    const bodyGain = ctx.createGain();
    bodyGain.gain.setValueAtTime(0.38, now + 0.068);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.125);
    bodyOsc.connect(bodyGain);
    bodyGain.connect(ctx.destination);
    bodyOsc.start(now + 0.068);
    bodyOsc.stop(now + 0.13);

    setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 300);
  } catch {
    // Ignore audio context restrictions if user has not interacted yet
  }
}

/**
 * Applies studio portrait lighting & white-balance harmonization to a canvas
 * (triggered manually by the Host via the "Studio Lighting" button).
 */
export function harmonizeCutoutLighting(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  try {
    const width = sourceCanvas.width;
    const height = sourceCanvas.height;
    const outCanvas = document.createElement('canvas');
    outCanvas.width = width;
    outCanvas.height = height;
    const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return sourceCanvas;

    ctx.drawImage(sourceCanvas, 0, 0);
    const imgData = ctx.getImageData(0, 0, width, height);
    const data = imgData.data;

    let sumY = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let count = 0;

    for (let i = 0; i < data.length; i += 4) {
      const a = data[i + 3];
      if (a > 64) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const y = 0.299 * r + 0.587 * g + 0.114 * b;
        sumY += y;
        sumR += r;
        sumG += g;
        sumB += b;
        count++;
      }
    }

    if (count < 50) return sourceCanvas;

    const avgY = sumY / count;
    const avgR = sumR / count;
    const avgG = sumG / count;
    const avgB = sumB / count;
    const avgGray = (avgR + avgG + avgB) / 3;

    // Target balanced studio luminance ~ 138
    const targetY = 138;
    const rawExposure = targetY / Math.max(35, avgY);
    const exposureGain = Math.max(0.82, Math.min(1.42, 1 + (rawExposure - 1) * 0.65));

    // Gentle gray-world color cast neutralization (30% strength so natural skin tones stay warm)
    const rBalance = Math.max(0.9, Math.min(1.12, 1 + ((avgGray / Math.max(20, avgR)) - 1) * 0.28));
    const gBalance = Math.max(0.92, Math.min(1.08, 1 + ((avgGray / Math.max(20, avgG)) - 1) * 0.22));
    const bBalance = Math.max(0.9, Math.min(1.12, 1 + ((avgGray / Math.max(20, avgB)) - 1) * 0.28));

    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      let r = data[i] * exposureGain * rBalance;
      let g = data[i + 1] * exposureGain * gBalance;
      let b = data[i + 2] * exposureGain * bBalance;

      // Subtle S-curve studio contrast boost around midpoint 128
      r = 128 + (r - 128) * 1.06;
      g = 128 + (g - 128) * 1.06;
      b = 128 + (b - 128) * 1.06;

      data[i] = Math.max(0, Math.min(255, Math.round(r)));
      data[i + 1] = Math.max(0, Math.min(255, Math.round(g)));
      data[i + 2] = Math.max(0, Math.min(255, Math.round(b)));
    }

    ctx.putImageData(imgData, 0, 0);
    return outCanvas;
  } catch {
    return sourceCanvas;
  }
}

export interface ParticipantPhotoInput {
  participantId: string;
  userId?: string;
  name: string;
  role?: string;
  frameDataUrl?: string | null;
  hasCamera?: boolean;
}

export interface SegmentedCutout {
  participant: ParticipantPhotoInput;
  cutoutCanvas: HTMLCanvasElement | null;
  rawImage: HTMLImageElement | HTMLCanvasElement | null;
  bounds: {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
    width: number;
    height: number;
  };
}

export type ParticipantCutoutResult = SegmentedCutout;

export interface RowSlotPlacement {
  participant: ParticipantPhotoInput;
  rowIndex: number; // 0 = front row, 1 = middle row, 2 = back row
  colIndex: number;
  totalInRow: number;
  centerX: number;
  anchorBottomY: number;
  targetHeight: number;
  scale: number;
}

let cachedImageSegmenter: ImageSegmenter | null = null;
let segmenterInitPromise: Promise<ImageSegmenter | null> | null = null;

export async function getGroupPhotoSegmenter(): Promise<ImageSegmenter | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return null;
  }
  if (cachedImageSegmenter) return cachedImageSegmenter;
  if (segmenterInitPromise) return segmenterInitPromise;

  segmenterInitPromise = (async () => {
    try {
      const vision = await FilesetResolver.forVisionTasks(
        'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@latest/wasm'
      );
      cachedImageSegmenter = await ImageSegmenter.createFromOptions(vision, {
        baseOptions: {
          modelAssetPath:
            'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
          delegate: 'GPU',
        },
        runningMode: 'IMAGE',
        outputCategoryMask: true,
        outputConfidenceMasks: false,
      });
      return cachedImageSegmenter;
    } catch (err) {
      console.warn('[GroupPhotoCompositor] MediaPipe ImageSegmenter fallback to silhouette mask:', err);
      return null;
    } finally {
      segmenterInitPromise = null;
    }
  })();

  return segmenterInitPromise;
}

/**
 * Computes tiered row placements (Front Row = 0, Middle Row = 1, Back Row = 2)
 * prioritizing hosts/co-hosts in the center of the front row unless preserveOrder is true.
 */
export function computeRowDistribution(
  participants: ParticipantPhotoInput[],
  canvasWidth = 1920,
  canvasHeight = 1080,
  preserveOrder = false
): RowSlotPlacement[] {
  if (participants.length === 0) return [];

  const sorted = preserveOrder
    ? [...participants]
    : [...participants].sort((a, b) => {
        const rank = (r?: string) => (r === 'host' ? 0 : r === 'co-host' ? 1 : 2);
        const diff = rank(a.role) - rank(b.role);
        if (diff !== 0) return diff;
        return (a.name || '').localeCompare(b.name || '');
      });

  const total = sorted.length;
  let rowCounts: number[];
  if (total <= 5) {
    rowCounts = [total];
  } else if (total <= 12) {
    const front = Math.ceil(total * 0.45);
    rowCounts = [front, total - front];
  } else {
    const front = Math.ceil(total * 0.34);
    const middle = Math.ceil((total - front) * 0.5);
    const back = total - front - middle;
    rowCounts = [front, middle, back];
  }

  // Reorder each row so highest priority participants sit near the horizontal center (when auto-sorted)
  const centerOrder = <T,>(items: T[]): T[] => {
    if (preserveOrder) return items;
    const result: T[] = new Array(items.length);
    let left = Math.floor((items.length - 1) / 2);
    let right = left + 1;
    items.forEach((item, idx) => {
      if (idx % 2 === 0) {
        result[left--] = item;
      } else {
        result[right++] = item;
      }
    });
    return result;
  };

  const placements: RowSlotPlacement[] = [];
  let cursor = 0;

  const rowBaseConfigs = [
    { anchorBottomY: Math.round(canvasHeight * 0.86), baseHeight: Math.round(canvasHeight * 0.46), scale: 1.0 },
    { anchorBottomY: Math.round(canvasHeight * 0.69), baseHeight: Math.round(canvasHeight * 0.39), scale: 0.86 },
    { anchorBottomY: Math.round(canvasHeight * 0.54), baseHeight: Math.round(canvasHeight * 0.33), scale: 0.74 },
  ];

  for (let r = 0; r < rowCounts.length; r++) {
    const count = rowCounts[r];
    if (count <= 0) continue;
    const slice = centerOrder(sorted.slice(cursor, cursor + count));
    cursor += count;

    const cfg = rowBaseConfigs[Math.min(r, rowBaseConfigs.length - 1)];
    const usableWidth = canvasWidth * (r === 0 ? 0.82 : r === 1 ? 0.86 : 0.88);
    const startX = (canvasWidth - usableWidth) / 2;
    const stepX = count === 1 ? 0 : usableWidth / count;
    const crowdScale = count > 8 ? Math.max(0.65, 8 / count) : 1;

    slice.forEach((p, cIdx) => {
      const centerX = count === 1 ? canvasWidth / 2 : startX + stepX * (cIdx + 0.5);
      placements.push({
        participant: p,
        rowIndex: r,
        colIndex: cIdx,
        totalInRow: count,
        centerX: Math.round(centerX),
        anchorBottomY: cfg.anchorBottomY,
        targetHeight: Math.round(cfg.baseHeight * crowdScale),
        scale: Number((cfg.scale * crowdScale).toFixed(3)),
      });
    });
  }

  return placements;
}

/**
 * Loads a dataURL/URL into an HTMLImageElement.
 */
export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = src;
  });
}

/**
 * Captures a single 640x480 JPEG dataURL from a live HTMLVideoElement.
 */
export function captureVideoElementFrame(videoEl: HTMLVideoElement, mirror = false): string | null {
  try {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
      return null;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 640;
    canvas.height = 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    const targetAspect = canvas.width / canvas.height;
    const videoAspect = vw / vh;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;
    if (videoAspect > targetAspect) {
      sw = vh * targetAspect;
      sx = (vw - sw) / 2;
    } else {
      sh = vw / targetAspect;
      sy = (vh - sh) / 2;
    }

    ctx.save();
    if (mirror) {
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    ctx.restore();
    return canvas.toDataURL('image/jpeg', 0.86);
  } catch {
    return null;
  }
}

/**
 * Extracts a person cutout from a participant's frame using MediaPipe ImageSegmenter
 * (or a soft studio portrait mask fallback if WebGL/WASM is unavailable).
 */
export async function segmentParticipantFrame(
  participant: ParticipantPhotoInput,
  enableMLSegmentation = true
): Promise<SegmentedCutout> {
  const defaultBounds = { minX: 80, minY: 40, maxX: 560, maxY: 480, width: 480, height: 440 };
  if (!participant.frameDataUrl) {
    return {
      participant,
      cutoutCanvas: null,
      rawImage: null,
      bounds: defaultBounds,
    };
  }

  let img: HTMLImageElement;
  try {
    img = await loadImageElement(participant.frameDataUrl);
  } catch {
    return {
      participant,
      cutoutCanvas: null,
      rawImage: null,
      bounds: defaultBounds,
    };
  }

  const width = img.naturalWidth || img.width || 640;
  const height = img.naturalHeight || img.height || 480;
  const outCanvas = document.createElement('canvas');
  outCanvas.width = width;
  outCanvas.height = height;
  const ctx = outCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return { participant, cutoutCanvas: null, rawImage: img, bounds: defaultBounds };
  }

  ctx.drawImage(img, 0, 0, width, height);

  let segmentedSuccess = false;
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;

  if (enableMLSegmentation) {
    const segmenter = await getGroupPhotoSegmenter();
    if (segmenter) {
      try {
        const result = segmenter.segment(img);
        const mask = result?.categoryMask;
        if (mask) {
          const maskArray = mask.getAsUint8Array();
          const imgData = ctx.getImageData(0, 0, width, height);
          const pixels = imgData.data;

          // Sample multiple points in the portrait zone and corners to reliably identify the person category
          // (MediaPipe selfie_segmenter uses category 0 for person and >0 for background, or vice-versa depending on model variant)
          const cornerIndices = [
            0,
            width - 1,
            (height - 1) * width,
            height * width - 1,
            Math.floor(height * 0.05) * width + Math.floor(width * 0.5),
          ];
          let zeroInCorners = 0;
          for (const cIdx of cornerIndices) {
            if (maskArray[cIdx] === 0) zeroInCorners++;
          }
          // If the majority of corners are 0, then 0 is background and person is >0; otherwise 0 is person
          const personIsZero = zeroInCorners <= 2;

          let personPixels = 0;
          let topCornersPersonPixels = 0;
          const topCornerZoneW = Math.floor(width * 0.14);
          const topCornerZoneH = Math.floor(height * 0.14);

          for (let i = 0; i < maskArray.length; i++) {
            const category = maskArray[i];
            const isPerson = personIsZero ? category === 0 : category > 0;
            const pIdx = i * 4;
            if (isPerson) {
              personPixels++;
              const x = i % width;
              const y = Math.floor(i / width);
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
              if (y < topCornerZoneH && (x < topCornerZoneW || x >= width - topCornerZoneW)) {
                topCornersPersonPixels++;
              }
            } else {
              pixels[pIdx + 3] = 0;
            }
          }

          const totalPixels = width * height;
          const personRatio = personPixels / Math.max(1, totalPixels);
          const topCornerTotal = Math.max(1, topCornerZoneW * topCornerZoneH * 2);
          const topCornerRatio = topCornersPersonPixels / topCornerTotal;

          // Reject inverted/unsegmented rectangular masks (e.g. if >75% of the frame or >50% of top corners are marked as person)
          if (
            maxX > minX + 48 &&
            maxY > minY + 48 &&
            personRatio >= 0.06 &&
            personRatio <= 0.76 &&
            topCornerRatio <= 0.45
          ) {
            // Soft 2px alpha edge feathering + gentle bottom torso blend for studio-grade compositing
            const alphaCopy = new Uint8Array(totalPixels);
            for (let i = 0; i < totalPixels; i++) {
              alphaCopy[i] = pixels[i * 4 + 3];
            }
            const featherBottomStart = Math.max(minY, maxY - Math.round((maxY - minY) * 0.08));
            for (let y = Math.max(1, minY); y < Math.min(height - 1, maxY); y++) {
              const bottomFade =
                y > featherBottomStart
                  ? Math.max(0.25, 1 - (y - featherBottomStart) / Math.max(1, maxY - featherBottomStart + 4))
                  : 1;
              for (let x = Math.max(1, minX); x < Math.min(width - 1, maxX); x++) {
                const idx = y * width + x;
                const centerA = alphaCopy[idx];
                const leftA = alphaCopy[idx - 1];
                const rightA = alphaCopy[idx + 1];
                const upA = alphaCopy[idx - width];
                const downA = alphaCopy[idx + width];
                if (centerA !== leftA || centerA !== rightA || centerA !== upA || centerA !== downA) {
                  const avg = (centerA * 2 + leftA + rightA + upA + downA) / 6;
                  pixels[idx * 4 + 3] = Math.round(avg * bottomFade);
                } else if (bottomFade < 1 && centerA > 0) {
                  pixels[idx * 4 + 3] = Math.round(centerA * bottomFade);
                }
              }
            }
            ctx.putImageData(imgData, 0, 0);
            segmentedSuccess = true;
          }
          mask.close();
        }
      } catch (err) {
        console.warn('[GroupPhotoCompositor] Segmentation pass failed, using portrait vignette fallback:', err);
      }
    }
  }

  if (!segmentedSuccess) {
    // Soft portrait silhouette fallback so person blends cleanly without harsh rectangular corners
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.beginPath();
    const cx = width / 2;
    const cy = height * 0.54;
    const rx = width * 0.38;
    const ry = height * 0.46;
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.drawImage(img, 0, 0, width, height);
    ctx.restore();
    minX = Math.round(cx - rx);
    maxX = Math.round(cx + rx);
    minY = Math.round(cy - ry);
    maxY = Math.round(cy + ry);
  }

  return {
    participant,
    cutoutCanvas: outCanvas,
    rawImage: img,
    bounds: {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(60, maxX - minX),
      height: Math.max(60, maxY - minY),
    },
  };
}

function getInitials(name: string): string {
  const parts = (name || 'Participant').trim().split(/\s+/);
  if (parts.length >= 2) {
    return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
  }
  return (name || 'P').slice(0, 2).toUpperCase();
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function drawSceneBackground(
  ctx: CanvasRenderingContext2D,
  templateId: GroupPhotoTemplateId,
  width: number,
  height: number,
  customBgImage?: HTMLImageElement | null
) {
  if (customBgImage) {
    ctx.drawImage(customBgImage, 0, 0, width, height);
    ctx.fillStyle = 'rgba(10, 20, 16, 0.28)';
    ctx.fillRect(0, 0, width, height);
    return;
  }

  if (templateId === 'auditorium') {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, '#0f241c');
    grad.addColorStop(0.55, '#19382b');
    grad.addColorStop(1, '#0d1b15');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Subtle architectural acoustic wall panels
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 2;
    for (let x = 120; x < width; x += 160) {
      ctx.beginPath();
      ctx.moveTo(x, 60);
      ctx.lineTo(x, height - 180);
      ctx.stroke();
    }

    // Warm overhead stage glow
    const glow = ctx.createRadialGradient(width / 2, 120, 40, width / 2, 320, 900);
    glow.addColorStop(0, 'rgba(52, 211, 153, 0.22)');
    glow.addColorStop(0.6, 'rgba(27, 107, 70, 0.08)');
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
  } else if (templateId === 'party') {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#1e1035');
    grad.addColorStop(0.5, '#3b1254');
    grad.addColorStop(1, '#131836');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Festive bokeh lights in background
    const bokehColors = [
      'rgba(251, 191, 36, 0.22)',
      'rgba(244, 114, 182, 0.20)',
      'rgba(52, 211, 153, 0.18)',
      'rgba(96, 165, 250, 0.20)',
      'rgba(167, 139, 250, 0.22)',
    ];
    for (let i = 0; i < 28; i++) {
      const bx = ((i * 197 + 83) % (width - 120)) + 60;
      const by = ((i * 131 + 47) % Math.round(height * 0.65)) + 50;
      const br = 28 + ((i * 29) % 65);
      const bGrad = ctx.createRadialGradient(bx, by, 2, bx, by, br);
      bGrad.addColorStop(0, bokehColors[i % bokehColors.length]);
      bGrad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bGrad;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (templateId === 'summit') {
    const grad = ctx.createLinearGradient(0, 0, 0, height);
    grad.addColorStop(0, '#0b132b');
    grad.addColorStop(0.6, '#1c2541');
    grad.addColorStop(1, '#0f172a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);

    // Spotlight beams
    for (const beamX of [width * 0.25, width * 0.5, width * 0.75]) {
      const beam = ctx.createRadialGradient(beamX, 0, 10, beamX, height * 0.55, 520);
      beam.addColorStop(0, 'rgba(96, 165, 250, 0.20)');
      beam.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = beam;
      ctx.fillRect(0, 0, width, height);
    }
  } else {
    // sage_studio or mosaic
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, '#123524');
    grad.addColorStop(0.5, '#1B6B46');
    grad.addColorStop(1, '#0d261a');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  }
}

function drawForegroundProps(
  ctx: CanvasRenderingContext2D,
  templateId: GroupPhotoTemplateId,
  width: number,
  height: number
) {
  if (templateId === 'auditorium') {
    // Sleek executive curved conference table in foreground masking bottom cutout edges
    const deskTopY = Math.round(height * 0.82);
    const deskGrad = ctx.createLinearGradient(0, deskTopY, 0, height);
    deskGrad.addColorStop(0, '#2c1d14');
    deskGrad.addColorStop(0.18, '#3f2a1d');
    deskGrad.addColorStop(1, '#1a110b');
    ctx.fillStyle = deskGrad;
    ctx.beginPath();
    ctx.moveTo(0, deskTopY + 28);
    ctx.quadraticCurveTo(width / 2, deskTopY - 22, width, deskTopY + 28);
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();
    ctx.fill();

    // Emerald accent rim along table edge
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, deskTopY + 28);
    ctx.quadraticCurveTo(width / 2, deskTopY - 22, width, deskTopY + 28);
    ctx.stroke();
  } else if (templateId === 'party') {
    // Foreground 3D confetti & streamers layered in front of participants
    const confettiColors = ['#fbbf24', '#f472b6', '#34d399', '#60a5fa', '#a78bfa', '#fb7185'];
    for (let i = 0; i < 65; i++) {
      const cx = (i * 173 + 41) % width;
      const cy = (i * 97 + 29) % (height - 110);
      const cw = 8 + (i % 9);
      const ch = 5 + (i % 6);
      const angle = ((i * 37) % 360) * (Math.PI / 180);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(angle);
      ctx.fillStyle = confettiColors[i % confettiColors.length];
      ctx.globalAlpha = 0.85;
      ctx.fillRect(-cw / 2, -ch / 2, cw, ch);
      ctx.restore();
    }
  }
}

export interface RenderGroupPhotoOptions {
  cutouts: SegmentedCutout[];
  templateId: GroupPhotoTemplateId;
  meetingTitle?: string;
  meetingDate?: string;
  appName?: string;
  customBannerText?: string;
  customSubtitleText?: string;
  customBgImage?: HTMLImageElement | null;
  aspectRatio?: GroupPhotoAspectRatio;
  nameTagMode?: GroupPhotoNameTagMode;
  enhanceLighting?: boolean;
  participantOverrides?: Record<
    string,
    {
      style?: ParticipantCutoutStyle;
      flipped?: boolean;
    }
  >;
  width?: number;
  height?: number;
  targetCanvas?: HTMLCanvasElement | null;
  preserveOrder?: boolean;
}

function formatParticipantDisplayName(
  name: string,
  role: string | undefined,
  mode: GroupPhotoNameTagMode,
  includeRoleInFull = false
): string {
  if (mode === 'hidden') return '';
  const clean = (name || 'Participant').trim();
  if (mode === 'first_name') {
    return (clean.split(/\s+/)[0] || clean).slice(0, 18);
  }
  const roleSuffix =
    includeRoleInFull && role === 'host'
      ? ' (Host)'
      : includeRoleInFull && role === 'co-host'
      ? ' (Co-Host)'
      : '';
  return `${clean}${roleSuffix}`.slice(0, 26);
}

/**
 * Renders the complete HD Group Photograph onto a canvas and returns it.
 * Note: The "📸 Captured on Konn3ct" bottom watermark is permanently preserved.
 */
export function renderGroupPhotoCanvas(options: RenderGroupPhotoOptions): HTMLCanvasElement {
  const ratioPreset = GROUP_PHOTO_ASPECT_RATIOS.find((r) => r.id === options.aspectRatio);
  const width = options.width || ratioPreset?.width || 1920;
  const height = options.height || ratioPreset?.height || 1080;
  const nameTagMode: GroupPhotoNameTagMode = options.nameTagMode || 'full';
  const canvas = options.targetCanvas || document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  drawSceneBackground(ctx, options.templateId, width, height, options.customBgImage);

  const title = options.meetingTitle || 'Konn3ct Meeting';
  const dateStr =
    options.meetingDate ||
    new Date().toLocaleDateString(undefined, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  const appName = options.appName || 'Konn3ct';

  // Top Header Pill
  const headerPadX = Math.max(32, Math.round(width * 0.03));
  const headerH = options.customSubtitleText ? 82 : 68;
  ctx.save();
  drawRoundedRect(ctx, headerPadX, 32, width - headerPadX * 2, headerH, 18);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.58)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = `bold ${width < 1300 ? 22 : 26}px Inter, system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  const headerBanner =
    options.templateId === 'party'
      ? `🎉 ${options.customBannerText || title}`
      : options.customBannerText || title;
  const titleY = options.customSubtitleText ? 56 : 66;
  ctx.fillText(headerBanner, headerPadX + 26, titleY);

  if (options.customSubtitleText) {
    ctx.fillStyle = '#34d399';
    ctx.font = '600 15px Inter, system-ui, sans-serif';
    ctx.fillText(options.customSubtitleText.slice(0, 64), headerPadX + 26, 84);
  }

  ctx.fillStyle = 'rgba(255, 255, 255, 0.78)';
  ctx.font = `600 ${width < 1300 ? 15 : 18}px Inter, system-ui, sans-serif`;
  ctx.textAlign = 'right';
  ctx.fillText(
    `${dateStr}  •  ${options.cutouts.length} Participant${options.cutouts.length === 1 ? '' : 's'}`,
    width - headerPadX - 26,
    titleY
  );
  ctx.restore();

  if (options.templateId === 'mosaic') {
    // Framed Card Grid Layout
    const total = Math.max(1, options.cutouts.length);
    const cols =
      width <= height
        ? total === 1
          ? 1
          : total <= 4
          ? 2
          : total <= 9
          ? 3
          : 4
        : total === 1
        ? 1
        : total <= 4
        ? 2
        : total <= 9
        ? 3
        : total <= 16
        ? 4
        : 5;
    const rows = Math.ceil(total / cols);
    const padX = Math.max(40, Math.round(width * 0.038));
    const topY = 32 + headerH + 24;
    const bottomPad = 92;
    const gap = 18;
    const availW = width - padX * 2 - gap * (cols - 1);
    const availH = height - topY - bottomPad - gap * (rows - 1);
    const cardW = Math.floor(availW / cols);
    const cardH = Math.floor(availH / rows);

    options.cutouts.forEach((item, idx) => {
      const r = Math.floor(idx / cols);
      const c = idx % cols;
      const itemsInThisRow = r === rows - 1 ? total - r * cols : cols;
      const rowOffsetX = ((cols - itemsInThisRow) * (cardW + gap)) / 2;
      const x = padX + rowOffsetX + c * (cardW + gap);
      const y = topY + r * (cardH + gap);
      const override = options.participantOverrides?.[item.participant.participantId];
      const forceAvatar = override?.style === 'avatar';
      const isFlipped = Boolean(override?.flipped);

      ctx.save();
      drawRoundedRect(ctx, x, y, cardW, cardH, 20);
      ctx.fillStyle = '#182820';
      ctx.fill();
      ctx.clip();

      if (item.rawImage && !forceAvatar) {
        const iw = (item.rawImage as any).naturalWidth || item.rawImage.width || 640;
        const ih = (item.rawImage as any).naturalHeight || item.rawImage.height || 480;
        const scale = Math.max(cardW / iw, cardH / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        ctx.save();
        if (isFlipped) {
          ctx.translate(x + cardW, y);
          ctx.scale(-1, 1);
          ctx.drawImage(item.rawImage, (cardW - dw) / 2, (cardH - dh) / 2, dw, dh);
        } else {
          ctx.drawImage(item.rawImage, x + (cardW - dw) / 2, y + (cardH - dh) / 2, dw, dh);
        }
        ctx.restore();
      } else {
        const avatarR = Math.min(cardW, cardH) * 0.22;
        ctx.fillStyle = '#1B6B46';
        ctx.beginPath();
        ctx.arc(x + cardW / 2, y + cardH / 2 - 10, avatarR, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.round(avatarR * 0.8)}px Inter, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(getInitials(item.participant.name), x + cardW / 2, y + cardH / 2 - 10);
      }

      // Nameplate pill
      const displayLabel = formatParticipantDisplayName(
        item.participant.name,
        item.participant.role,
        nameTagMode,
        true
      );
      if (displayLabel) {
        drawRoundedRect(ctx, x + 14, y + cardH - 46, Math.min(cardW - 28, 260), 32, 10);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.fill();
        ctx.fillStyle = '#ffffff';
        ctx.font = '600 15px Inter, system-ui, sans-serif';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(displayLabel, x + 26, y + cardH - 30);
      }
      ctx.restore();

      ctx.save();
      drawRoundedRect(ctx, x, y, cardW, cardH, 20);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.restore();
    });
  } else {
    // Cutout Together Mode (auditorium, party, summit, sage_studio)
    const placements = computeRowDistribution(
      options.cutouts.map((c) => c.participant),
      width,
      height,
      Boolean(options.preserveOrder)
    );
    const cutoutMap = new Map<string, SegmentedCutout>();
    for (const c of options.cutouts) {
      cutoutMap.set(c.participant.participantId, c);
    }

    // Render from back row (highest rowIndex) to front row (rowIndex 0)
    const backToFront = [...placements].sort((a, b) => b.rowIndex - a.rowIndex);

    for (const slot of backToFront) {
      const seg = cutoutMap.get(slot.participant.participantId);
      const override = options.participantOverrides?.[slot.participant.participantId];
      const styleMode: ParticipantCutoutStyle = override?.style || 'cutout';
      const isFlipped = Boolean(override?.flipped);

      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 8;

      if (styleMode === 'oval' && seg?.rawImage) {
        // Framed Portrait Oval Badge
        const rx = Math.round(slot.targetHeight * 0.34);
        const ry = Math.round(slot.targetHeight * 0.42);
        const cy = slot.anchorBottomY - ry - 12;
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(slot.centerX, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.closePath();
        ctx.clip();
        const iw = (seg.rawImage as any).naturalWidth || seg.rawImage.width || 640;
        const ih = (seg.rawImage as any).naturalHeight || seg.rawImage.height || 480;
        const scale = Math.max((rx * 2) / iw, (ry * 2) / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        if (isFlipped) {
          ctx.translate(slot.centerX, cy);
          ctx.scale(-1, 1);
          ctx.drawImage(seg.rawImage, -dw / 2, -dh / 2, dw, dh);
        } else {
          ctx.drawImage(seg.rawImage, slot.centerX - dw / 2, cy - dh / 2, dw, dh);
        }
        ctx.restore();

        ctx.beginPath();
        ctx.ellipse(slot.centerX, cy, rx, ry, 0, 0, Math.PI * 2);
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.65)';
        ctx.stroke();
      } else if (styleMode !== 'avatar' && seg?.cutoutCanvas) {
        const sourceCanvas = options.enhanceLighting
          ? harmonizeCutoutLighting(seg.cutoutCanvas)
          : seg.cutoutCanvas;
        const { minX, minY, width: bw, height: bh } = seg.bounds;
        const scale = slot.targetHeight / bh;
        const drawW = bw * scale;
        const drawH = slot.targetHeight;
        const drawX = slot.centerX - drawW / 2;
        const drawY = slot.anchorBottomY - drawH;

        if (isFlipped) {
          ctx.save();
          ctx.translate(slot.centerX, drawY);
          ctx.scale(-1, 1);
          ctx.drawImage(
            sourceCanvas,
            minX,
            minY,
            bw,
            bh,
            -drawW / 2,
            0,
            drawW,
            drawH
          );
          ctx.restore();
        } else {
          ctx.drawImage(
            sourceCanvas,
            minX,
            minY,
            bw,
            bh,
            drawX,
            drawY,
            drawW,
            drawH
          );
        }
      } else {
        // Styled circular avatar medallion when participant camera is off or avatar style selected
        const radius = Math.round(slot.targetHeight * 0.28);
        const cy = slot.anchorBottomY - slot.targetHeight * 0.48;
        ctx.fillStyle = '#1B6B46';
        ctx.beginPath();
        ctx.arc(slot.centerX, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = '#34d399';
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.font = `bold ${Math.round(radius * 0.72)}px Inter, system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(getInitials(slot.participant.name), slot.centerX, cy);
      }
      ctx.restore();

      // Draw subtle floating name tag for front/middle rows or small rooms (respecting nameTagMode)
      const labelText = formatParticipantDisplayName(
        slot.participant.name,
        slot.participant.role,
        nameTagMode,
        false
      );
      if (placements.length <= 24 && labelText) {
        ctx.save();
        const tagW = Math.min(190, Math.max(96, labelText.length * 9 + 28));
        const tagH = 28;
        const tagX = slot.centerX - tagW / 2;
        const tagY = slot.anchorBottomY - 36;
        drawRoundedRect(ctx, tagX, tagY, tagW, tagH, 14);
        ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(52, 211, 153, 0.45)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = '#f8fafc';
        ctx.font = '600 13px Inter, system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(labelText, slot.centerX, tagY + tagH / 2);
        ctx.restore();
      }
    }

    drawForegroundProps(ctx, options.templateId, width, height);
  }

  // Bottom Watermark Bar — ALWAYS preserved ("📸 Captured on Konn3ct")
  ctx.save();
  drawRoundedRect(ctx, width - 310, height - 58, 260, 38, 12);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.72)';
  ctx.fill();
  ctx.fillStyle = '#34d399';
  ctx.font = 'bold 15px Inter, system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`📸 Captured on ${appName}`, width - 180, height - 39);
  ctx.restore();

  return canvas;
}
