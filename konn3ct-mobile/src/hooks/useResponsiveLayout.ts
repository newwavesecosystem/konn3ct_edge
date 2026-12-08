import { Platform, useWindowDimensions } from 'react-native';

export interface ResponsiveLayout {
  width: number;
  height: number;
  isLandscape: boolean;
  /** True on iPad / Android tablets (Platform.isPad or width >= 768) */
  isTablet: boolean;
  /** True on wide tablet landscape (width >= 900 && landscape) */
  isLargeTablet: boolean;
  /** Centered max-width for auth/onboarding forms on tablet */
  authContentMaxWidth: number;
}

export interface GridTileDimensions {
  widthPercent: `${number}%`;
  height: number;
  marginPercent: `${number}%`;
  columns: number;
}

/**
 * Computes well-proportioned (~4:3 / 16:10) participant tile sizes for 5+ participant grids
 * on iPad landscape, iPad portrait, and phones so camera feeds are never squished into thin strips.
 */
export function computeMultiParticipantTileLayout(params: {
  totalItems: number;
  isTablet: boolean;
  isLandscape: boolean;
  stageWidth: number;
  stageHeight: number;
}): GridTileDimensions {
  const { totalItems, isTablet, isLandscape, stageWidth, stageHeight } = params;
  const safeW = Math.max(300, stageWidth);
  const safeH = Math.max(320, stageHeight);

  if (isTablet && isLandscape) {
    if (totalItems <= 6) {
      // 3 columns × 2 rows — matches the spacious ~4:3 feel of the 4-participant grid
      const tileW = safeW * 0.313;
      const maxFitH = Math.floor((safeH - 28) / 2);
      const idealH = Math.round(tileW * 0.78);
      return {
        widthPercent: '31.3%',
        height: Math.max(220, Math.min(maxFitH, idealH)),
        marginPercent: '1%',
        columns: 3,
      };
    }
    if (totalItems <= 9) {
      // 3 columns × 3 rows
      const tileW = safeW * 0.313;
      const maxFitH = Math.floor((safeH - 40) / 3);
      const idealH = Math.round(tileW * 0.72);
      return {
        widthPercent: '31.3%',
        height: Math.max(195, Math.min(maxFitH > 195 ? maxFitH : idealH, idealH)),
        marginPercent: '1%',
        columns: 3,
      };
    }
    // 10+ participants: 4 columns
    const tileW = safeW * 0.232;
    const idealH = Math.round(tileW * 0.75);
    return {
      widthPercent: '23.2%',
      height: Math.max(185, idealH),
      marginPercent: '0.9%',
      columns: 4,
    };
  }

  if (isTablet) {
    // iPad Portrait: 2 columns × 3 rows for 5–6 participants (keeps tall ~4:3 tiles)
    const tileW = safeW * 0.47;
    const maxFitH = Math.floor((safeH - 40) / 3);
    const idealH = Math.round(tileW * 0.75);
    return {
      widthPercent: '47%',
      height: Math.max(225, Math.min(maxFitH > 225 ? maxFitH : idealH, idealH)),
      marginPercent: '1.5%',
      columns: 2,
    };
  }

  // Phone 5+ participants: 2 columns
  const phoneH = Math.max(185, Math.floor((safeH - 36) / 3));
  return {
    widthPercent: '47%',
    height: phoneH,
    marginPercent: '1.5%',
    columns: 2,
  };
}

export function useResponsiveLayout(): ResponsiveLayout {
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const isIosPad = Platform.OS === 'ios' && Boolean((Platform as any).isPad);
  const isTablet = width >= 768 || isIosPad;
  const isLargeTablet = width >= 900 && isLandscape;

  return {
    width,
    height,
    isLandscape,
    isTablet,
    isLargeTablet,
    authContentMaxWidth: isTablet ? 460 : width,
  };
}
