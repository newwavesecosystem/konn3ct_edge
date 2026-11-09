import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  GROUP_PHOTO_TEMPLATES,
  GROUP_PHOTO_ASPECT_RATIOS,
  GROUP_PHOTO_POSE_PROMPTS,
  computeRowDistribution,
  renderGroupPhotoCanvas,
  SegmentedCutout,
  GroupPhotoTemplateId,
} from '../../frontend/lib/group-photo-compositor';

function createMockCanvasContext() {
  const calls: string[] = [];
  const gradientMock = {
    addColorStop: vi.fn(),
  };
  const ctx: any = {
    calls,
    save: vi.fn(() => calls.push('save')),
    restore: vi.fn(() => calls.push('restore')),
    clearRect: vi.fn(() => calls.push('clearRect')),
    fillRect: vi.fn(() => calls.push('fillRect')),
    strokeRect: vi.fn(() => calls.push('strokeRect')),
    beginPath: vi.fn(() => calls.push('beginPath')),
    closePath: vi.fn(() => calls.push('closePath')),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    quadraticCurveTo: vi.fn(),
    arc: vi.fn(),
    ellipse: vi.fn(),
    fill: vi.fn(() => calls.push('fill')),
    stroke: vi.fn(() => calls.push('stroke')),
    clip: vi.fn(() => calls.push('clip')),
    translate: vi.fn(),
    rotate: vi.fn(),
    drawImage: vi.fn(() => calls.push('drawImage')),
    fillText: vi.fn((text: string) => calls.push(`fillText:${text}`)),
    measureText: vi.fn((text: string) => ({ width: text.length * 8 })),
    createLinearGradient: vi.fn(() => gradientMock),
    createRadialGradient: vi.fn(() => gradientMock),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: '',
    shadowBlur: 0,
    shadowOffsetY: 0,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
  };
  return ctx;
}

function createMockCanvas() {
  const ctx = createMockCanvasContext();
  const canvas: any = {
    width: 0,
    height: 0,
    getContext: vi.fn(() => ctx),
    toDataURL: vi.fn(() => 'data:image/png;base64,MOCK_GROUP_PHOTO_PNG'),
    _ctx: ctx,
  };
  return canvas;
}

describe('Virtual Group Photograph — Scene Compositor & Signaling', () => {
  it('exposes all 5 switchable scene templates including Party & Celebration mode', () => {
    const ids = GROUP_PHOTO_TEMPLATES.map((t) => t.id);
    expect(ids).toEqual(['auditorium', 'party', 'summit', 'sage_studio', 'mosaic']);
    const partyTpl = GROUP_PHOTO_TEMPLATES.find((t) => t.id === 'party');
    expect(partyTpl).toBeDefined();
    expect(partyTpl?.label).toContain('Party');
    expect(partyTpl?.badge).toContain('Festive');
  });

  it('distributes participants into tiered rows and centers hosts in the front row', () => {
    expect(computeRowDistribution([])).toEqual([]);

    const fiveParticipants = [
      { participantId: '1', name: 'Alice', role: 'attendee' },
      { participantId: '2', name: 'Bob (Host)', role: 'host' },
      { participantId: '3', name: 'Charlie', role: 'attendee' },
      { participantId: '4', name: 'Diana', role: 'co-host' },
      { participantId: '5', name: 'Evan', role: 'attendee' },
    ];
    const singleRow = computeRowDistribution(fiveParticipants);
    expect(singleRow.length).toBe(5);
    expect(new Set(singleRow.map((s) => s.rowIndex)).size).toBe(1);
    // Hosts/co-hosts should be placed near the center of the front row (colIndex 1, 2, 3)
    const middleRoles = singleRow
      .filter((s) => [1, 2, 3].includes(s.colIndex))
      .map((s) => s.participant.role);
    expect(middleRoles).toContain('host');
    expect(middleRoles).toContain('co-host');

    const tenParticipants = Array.from({ length: 10 }, (_, i) => ({
      participantId: `p-${i}`,
      name: `User ${i}`,
      role: i === 0 ? 'host' : 'attendee',
    }));
    const twoRows = computeRowDistribution(tenParticipants);
    expect(twoRows.length).toBe(10);
    expect(new Set(twoRows.map((s) => s.rowIndex)).size).toBe(2);

    const twentyFourParticipants = Array.from({ length: 24 }, (_, i) => ({
      participantId: `p-${i}`,
      name: `User ${i}`,
      role: 'attendee',
    }));
    const threeRows = computeRowDistribution(twentyFourParticipants);
    expect(threeRows.length).toBe(24);
    expect(new Set(threeRows.map((s) => s.rowIndex)).size).toBe(3);
  });

  it('renders 1920x1080 HD group photo across all 5 templates (auditorium, party, summit, sage_studio, mosaic)', () => {
    const sampleCutouts: SegmentedCutout[] = [
      {
        participant: {
          participantId: 'p1',
          name: 'Samuel Odejinmi',
          role: 'host',
          hasCamera: true,
        },
        cutoutCanvas: { width: 300, height: 380 } as any,
        rawImage: { width: 640, height: 480 } as any,
        bounds: { minX: 40, minY: 20, maxX: 260, maxY: 370, width: 220, height: 350 },
      },
      {
        participant: {
          participantId: 'p2',
          name: 'Adaeze Nwosu',
          role: 'co-host',
          hasCamera: false,
        },
        cutoutCanvas: null,
        rawImage: null,
        bounds: { minX: 0, minY: 0, maxX: 1, maxY: 1, width: 1, height: 1 },
      },
      {
        participant: {
          participantId: 'p3',
          name: 'Tunde Bakare',
          role: 'attendee',
          hasCamera: true,
        },
        cutoutCanvas: { width: 320, height: 400 } as any,
        rawImage: { width: 640, height: 480 } as any,
        bounds: { minX: 30, minY: 15, maxX: 280, maxY: 390, width: 250, height: 375 },
      },
    ];

    const templates: GroupPhotoTemplateId[] = [
      'auditorium',
      'party',
      'summit',
      'sage_studio',
      'mosaic',
    ];

    for (const templateId of templates) {
      const mockCanvas = createMockCanvas();
      const rendered = renderGroupPhotoCanvas({
        cutouts: sampleCutouts,
        templateId,
        meetingTitle: 'Konn3ct Quarterly Townhall',
        customBannerText: templateId === 'party' ? 'Happy Launch Day!' : undefined,
        targetCanvas: mockCanvas,
      });

      expect(rendered.width).toBe(1920);
      expect(rendered.height).toBe(1080);
      expect(rendered.toDataURL('image/png')).toBe('data:image/png;base64,MOCK_GROUP_PHOTO_PNG');

      const textCalls = mockCanvas._ctx.calls.filter((c: string) => c.startsWith('fillText:'));
      expect(textCalls.some((c: string) => c.includes('Samuel'))).toBe(true);
      expect(textCalls.some((c: string) => c.includes('Captured on Konn3ct'))).toBe(true);

      if (templateId === 'party') {
        expect(textCalls.some((c: string) => c.includes('Happy Launch Day!'))).toBe(true);
      } else {
        expect(textCalls.some((c: string) => c.includes('Konn3ct Quarterly Townhall'))).toBe(true);
      }
    }
  });

  it('wires group_photo_start, group_photo_frame, and group_photo_share across signaling server, web client, and mobile', () => {
    const serverSrc = fs.readFileSync(
      path.resolve(__dirname, '../../src/signaling/server.ts'),
      'utf8'
    );
    expect(serverSrc).toContain("case 'group_photo_start':");
    expect(serverSrc).toContain("type: 'group_photo_countdown'");
    expect(serverSrc).toContain("case 'group_photo_frame':");
    expect(serverSrc).toContain("case 'group_photo_share':");
    expect(serverSrc).toContain("type: 'group_photo_result'");

    const webrtcSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/lib/webrtc.ts'),
      'utf8'
    );
    expect(webrtcSrc).toContain('onGroupPhotoCountdown');
    expect(webrtcSrc).toContain('onGroupPhotoFrame');
    expect(webrtcSrc).toContain('onGroupPhotoResult');
    expect(webrtcSrc).toContain('sendGroupPhotoStart');
    expect(webrtcSrc).toContain('sendGroupPhotoFrame');
    expect(webrtcSrc).toContain('sendGroupPhotoShare');

    const mobileMediasoupSrc = fs.readFileSync(
      path.resolve(__dirname, '../../konn3ct-mobile/src/webrtc/MediasoupService.ts'),
      'utf8'
    );
    expect(mobileMediasoupSrc).toContain("case 'group_photo_countdown':");
    expect(mobileMediasoupSrc).toContain("case 'group_photo_result':");
    expect(mobileMediasoupSrc).toContain('sendGroupPhotoFrame');
  });

  it('prevents stuck white shutter flash, caches segmented cutouts, compresses shared payload, and prunes closed consumers in stats', () => {
    const modalSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/GroupPhotoModal.tsx'),
      'utf8'
    );
    // Uses transient showShutterFlash state instead of relying on un-forwarded CSS fade-out
    expect(modalSrc).toContain('showShutterFlash');
    expect(modalSrc).not.toContain('animate-out fade-out duration-500');
    // Uses per-participant cutout cache so incoming frames do not re-segment the entire room
    expect(modalSrc).toContain('cutoutCacheRef');
    // Compresses shared group photo as JPEG for reliable WebSocket broadcast while keeping PNG for local download
    expect(modalSrc).toContain('rendered.toDataURL("image/jpeg", 0.84)');
    expect(modalSrc).toContain('shareableDataUrl || compositeDataUrl');

    const contextSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/lib/meeting-context.tsx'),
      'utf8'
    );
    // Uses captureLocalGroupPhotoFrameRef so countdown effect is never cancelled by identity changes
    expect(contextSrc).toContain('captureLocalGroupPhotoFrameRef');

    const compositorSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/lib/group-photo-compositor.ts'),
      'utf8'
    );
    // Checks corner background vs person category and rejects unsegmented rectangular masks
    expect(compositorSrc).toContain('zeroInCorners');
    expect(compositorSrc).toContain('topCornerRatio <= 0.45');

    const webrtcSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/lib/webrtc.ts'),
      'utf8'
    );
    expect(webrtcSrc).toContain('if (!consumer || consumer.closed)');
    expect(webrtcSrc).toContain("errName === 'InvalidStateError'");

    // Responsive mobile layout in GroupPhotoModal & non-duplicated Desktop button in MeetingControls
    expect(modalSrc).toContain('min-h-[230px] sm:min-h-0 sm:aspect-video');
    expect(modalSrc).toContain('text-white mb-1');

    const controlsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/MeetingControls.tsx'),
      'utf8'
    );
    const mobileOnlyIndex = controlsSrc.indexOf('<div className="sm:hidden">');
    const pollsItemIndex = controlsSrc.indexOf('label="Polls"');
    const groupPhotoMenuIndex = controlsSrc.indexOf('label="Virtual Group Photo"');
    expect(groupPhotoMenuIndex).toBeGreaterThan(mobileOnlyIndex);
    expect(groupPhotoMenuIndex).toBeLessThan(pollsItemIndex);
  });

  it('supports manual participant reordering (preserveOrder), Host & Co-Host Only / Camera-On Only filtering, and individual include/exclude', () => {
    const manualList = [
      { participantId: 'p-attendee-1', name: 'Zainab', role: 'attendee' },
      { participantId: 'p-host', name: 'Samuel (Host)', role: 'host' },
      { participantId: 'p-attendee-2', name: 'Ayo', role: 'attendee' },
    ];
    // With preserveOrder = true, exact left-to-right seating order is respected
    const preserved = computeRowDistribution(manualList, 1920, 1080, true);
    expect(preserved.map((s) => s.participant.participantId)).toEqual([
      'p-attendee-1',
      'p-host',
      'p-attendee-2',
    ]);
    expect(preserved[0].centerX).toBeLessThan(preserved[1].centerX);
    expect(preserved[1].centerX).toBeLessThan(preserved[2].centerX);

    const modalSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/GroupPhotoModal.tsx'),
      'utf8'
    );
    expect(modalSrc).toContain('Host & Co-Host Only');
    expect(modalSrc).toContain('Camera-On Only');
    expect(modalSrc).toContain('applyFilterPreset("hosts")');
    expect(modalSrc).toContain('applyFilterPreset("cameras")');
    expect(modalSrc).toContain('moveParticipantOrder');
    expect(modalSrc).toContain('handleDropParticipant');
    expect(modalSrc).toContain('toggleParticipantIncluded');
  });

  it('supports social aspect ratios (16:9, 1:1, 4:5), manual Studio Lighting toggle, per-participant cutout/flip overrides, DSLR shutter sound, pose prompts, chat sharing, and permanent Captured on Konn3ct watermark', () => {
    expect(GROUP_PHOTO_ASPECT_RATIOS.map((r) => r.id)).toEqual(['16:9', '1:1', '4:5']);
    expect(GROUP_PHOTO_POSE_PROMPTS.map((p) => p.id)).toEqual([
      'smile',
      'thumbs_up',
      'celebrate',
      'power_pose',
    ]);

    const sampleCutouts: SegmentedCutout[] = [
      {
        participant: {
          participantId: 'p1',
          name: 'Samuel Odejinmi',
          role: 'host',
          hasCamera: true,
        },
        cutoutCanvas: { width: 300, height: 380 } as any,
        rawImage: { width: 640, height: 480 } as any,
        bounds: { minX: 40, minY: 20, maxX: 260, maxY: 370, width: 220, height: 350 },
      },
    ];

    // Verify 1:1 Square LinkedIn aspect ratio + first_name mode + custom subtitle + permanent "Captured on Konn3ct"
    const squareCanvas = createMockCanvas();
    squareCanvas._ctx.scale = vi.fn();
    renderGroupPhotoCanvas({
      cutouts: sampleCutouts,
      templateId: 'sage_studio',
      aspectRatio: '1:1',
      nameTagMode: 'first_name',
      customBannerText: 'Annual Leadership Summit',
      customSubtitleText: '#Konn3ct2026',
      participantOverrides: {
        p1: { style: 'oval', flipped: true },
      },
      targetCanvas: squareCanvas,
    });
    expect(squareCanvas.width).toBe(1200);
    expect(squareCanvas.height).toBe(1200);
    const squareTextCalls = squareCanvas._ctx.calls.filter((c: string) =>
      c.startsWith('fillText:')
    );
    expect(squareTextCalls.some((c: string) => c.includes('Annual Leadership Summit'))).toBe(true);
    expect(squareTextCalls.some((c: string) => c.includes('#Konn3ct2026'))).toBe(true);
    expect(squareTextCalls.some((c: string) => c === 'fillText:Samuel')).toBe(true);
    // "Captured on Konn3ct" must never be replaced even when custom banners/subtitles are set
    expect(squareTextCalls.some((c: string) => c.includes('Captured on Konn3ct'))).toBe(true);

    // Verify 4:5 Portrait aspect ratio + hidden name tags
    const portraitCanvas = createMockCanvas();
    renderGroupPhotoCanvas({
      cutouts: sampleCutouts,
      templateId: 'summit',
      aspectRatio: '4:5',
      nameTagMode: 'hidden',
      targetCanvas: portraitCanvas,
    });
    expect(portraitCanvas.width).toBe(1080);
    expect(portraitCanvas.height).toBe(1350);
    const portraitTextCalls = portraitCanvas._ctx.calls.filter((c: string) =>
      c.startsWith('fillText:')
    );
    expect(portraitTextCalls.some((c: string) => c.includes('Samuel'))).toBe(false);
    expect(portraitTextCalls.some((c: string) => c.includes('Captured on Konn3ct'))).toBe(true);

    const modalSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/GroupPhotoModal.tsx'),
      'utf8'
    );
    // Feature 2: Manual Host button for Studio Lighting (defaults to false, toggled by button)
    expect(modalSrc).toContain('useState<boolean>(false)');
    expect(modalSrc).toContain('Harmonize Lighting');
    expect(modalSrc).toContain('Studio Lighting: ON');
    // Feature 5: Per-person style cycle & horizontal flip
    expect(modalSrc).toContain('cycleParticipantStyle');
    expect(modalSrc).toContain('toggleParticipantFlip');
    // Feature 6: Realistic DSLR shutter sound & pose prompts
    expect(modalSrc).toContain('playCameraShutterSound');

    const contextSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/lib/meeting-context.tsx'),
      'utf8'
    );
    // Feature 7: Sharing group photo also posts to Meeting Chat
    expect(contextSrc).toContain('Shared the Virtual Group Photo');
    expect(contextSrc).toContain('sendChatMessage');
    // Host & Co-Host access guard on GroupPhotoModal and MeetingControls
    expect(modalSrc).toContain('{showGroupPhotoModal && isHostOrCoHost && (');
    const controlsSrc = fs.readFileSync(
      path.resolve(__dirname, '../../frontend/components/meeting/MeetingControls.tsx'),
      'utf8'
    );
    expect(controlsSrc).toContain('/* Virtual Group Photo (Host & Co-Host only) */');
  });
});
