export type VideoFitMode = "cover" | "contain";

export interface VideoFitInput {
  videoWidth: number;
  videoHeight: number;
  tileWidth: number;
  tileHeight: number;
  /** Global "Original Ratio" preference from SettingsPanel */
  forceOriginalRatio?: boolean;
  /** Optional per-tile manual override from the tile 3-dot menu */
  userOverride?: VideoFitMode | null;
}

/**
 * Computes Google Meet–style smart video framing:
 * - Desktop (16:9) -> Desktop (16:9) uses "cover" for sleek edge-to-edge fill.
 * - Mobile Portrait (9:16) -> Desktop Landscape (16:9), or Desktop Landscape -> Mobile Portrait,
 *   or any aspect mismatch > 1.35x automatically switches to "contain" so faces/edges are never cut off.
 */
export function computeVideoFitMode({
  videoWidth,
  videoHeight,
  tileWidth,
  tileHeight,
  forceOriginalRatio = false,
  userOverride = null,
}: VideoFitInput): VideoFitMode {
  if (userOverride === "cover" || userOverride === "contain") {
    return userOverride;
  }
  if (forceOriginalRatio) {
    return "contain";
  }

  // Fallback when dimensions aren't ready yet
  if (videoWidth <= 0 || videoHeight <= 0 || tileWidth <= 0 || tileHeight <= 0) {
    return "contain";
  }

  const streamIsPortrait = videoHeight > videoWidth * 1.05;
  const streamIsLandscape = videoWidth > videoHeight * 1.05;
  const tileIsPortrait = tileHeight > tileWidth * 1.05;
  const tileIsLandscape = tileWidth > tileHeight * 1.05;

  // Different orientations (e.g. mobile 9:16 on desktop 16:9, or desktop 16:9 on mobile portrait)
  if ((streamIsPortrait && tileIsLandscape) || (streamIsLandscape && tileIsPortrait)) {
    return "contain";
  }

  const streamRatio = videoWidth / videoHeight;
  const tileRatio = tileWidth / tileHeight;
  const mismatch = Math.max(streamRatio / tileRatio, tileRatio / streamRatio);

  // Even same-side orientation (e.g. ultra-wide vs square) shouldn't crop > 35%
  if (mismatch > 1.35) {
    return "contain";
  }

  return "cover";
}
