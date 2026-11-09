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
 * prioritizing hosts/co-hosts in the center of the front row.
 */
export function computeRowDistribution(
  participants: ParticipantPhotoInput[],
  canvasWidth = 1920,
  canvasHeight = 1080
): RowSlotPlacement[] {
  if (participants.length === 0) return [];

  const sorted = [...participants].sort((a, b) => {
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

  // Reorder each row so highest priority participants sit near the horizontal center
  const centerOrder = <T,>(items: T[]): T[] => {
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

          ctx.putImageData(imgData, 0, 0);
          mask.close();

          // Reject inverted/unsegmented rectangular masks (e.g. if >75% of the frame or >50% of top corners are marked as person)
          if (
            maxX > minX + 48 &&
            maxY > minY + 48 &&
            personRatio >= 0.06 &&
            personRatio <= 0.76 &&
            topCornerRatio <= 0.45
          ) {
            segmentedSuccess = true;
          }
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
  customBgImage?: HTMLImageElement | null;
  width?: number;
  height?: number;
  targetCanvas?: HTMLCanvasElement | null;
}

/**
 * Renders the complete 1920x1080 HD Group Photograph onto a canvas and returns it.
 */
export function renderGroupPhotoCanvas(options: RenderGroupPhotoOptions): HTMLCanvasElement {
  const width = options.width || 1920;
  const height = options.height || 1080;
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
  ctx.save();
  drawRoundedRect(ctx, 56, 36, width - 112, 68, 18);
  ctx.fillStyle = 'rgba(15, 23, 42, 0.55)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.font = 'bold 26px Inter, system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  const headerBanner =
    options.templateId === 'party'
      ? `🎉 ${options.customBannerText || title}`
      : options.customBannerText || title;
  ctx.fillText(headerBanner, 84, 70);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.font = '600 18px Inter, system-ui, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`${dateStr}  •  ${options.cutouts.length} Participants`, width - 84, 70);
  ctx.restore();

  if (options.templateId === 'mosaic') {
    // Framed Card Grid Layout
    const total = Math.max(1, options.cutouts.length);
    const cols = total === 1 ? 1 : total <= 4 ? 2 : total <= 9 ? 3 : total <= 16 ? 4 : 5;
    const rows = Math.ceil(total / cols);
    const padX = 72;
    const topY = 132;
    const bottomPad = 92;
    const gap = 20;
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

      ctx.save();
      drawRoundedRect(ctx, x, y, cardW, cardH, 20);
      ctx.fillStyle = '#182820';
      ctx.fill();
      ctx.clip();

      if (item.rawImage) {
        const iw = (item.rawImage as any).naturalWidth || item.rawImage.width || 640;
        const ih = (item.rawImage as any).naturalHeight || item.rawImage.height || 480;
        const scale = Math.max(cardW / iw, cardH / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        ctx.drawImage(item.rawImage, x + (cardW - dw) / 2, y + (cardH - dh) / 2, dw, dh);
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
      drawRoundedRect(ctx, x + 14, y + cardH - 46, Math.min(cardW - 28, 260), 32, 10);
      ctx.fillStyle = 'rgba(15, 23, 42, 0.78)';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '600 15px Inter, system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      const roleSuffix =
        item.participant.role === 'host'
          ? ' (Host)'
          : item.participant.role === 'co-host'
          ? ' (Co-Host)'
          : '';
      ctx.fillText(
        `${item.participant.name}${roleSuffix}`.slice(0, 28),
        x + 26,
        y + cardH - 30
      );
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
      height
    );
    const cutoutMap = new Map<string, SegmentedCutout>();
    for (const c of options.cutouts) {
      cutoutMap.set(c.participant.participantId, c);
    }

    // Render from back row (highest rowIndex) to front row (rowIndex 0)
    const backToFront = [...placements].sort((a, b) => b.rowIndex - a.rowIndex);

    for (const slot of backToFront) {
      const seg = cutoutMap.get(slot.participant.participantId);
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 8;

      if (seg?.cutoutCanvas) {
        const { minX, minY, width: bw, height: bh } = seg.bounds;
        const scale = slot.targetHeight / bh;
        const drawW = bw * scale;
        const drawH = slot.targetHeight;
        const drawX = slot.centerX - drawW / 2;
        const drawY = slot.anchorBottomY - drawH;

        ctx.drawImage(
          seg.cutoutCanvas,
          minX,
          minY,
          bw,
          bh,
          drawX,
          drawY,
          drawW,
          drawH
        );
      } else {
        // Styled circular avatar medallion when participant camera is off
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

      // Draw subtle floating name tag for front/middle rows or small rooms
      if (placements.length <= 24) {
        ctx.save();
        const tagW = Math.min(180, Math.max(96, slot.participant.name.length * 10 + 28));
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
        ctx.fillText(slot.participant.name.slice(0, 18), slot.centerX, tagY + tagH / 2);
        ctx.restore();
      }
    }

    drawForegroundProps(ctx, options.templateId, width, height);
  }

  // Bottom Watermark Bar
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
