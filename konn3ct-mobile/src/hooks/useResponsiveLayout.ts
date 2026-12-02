import { useWindowDimensions } from 'react-native';

export interface ResponsiveLayout {
  width: number;
  height: number;
  isLandscape: boolean;
  /** True on iPad / Android tablets (width >= 768) */
  isTablet: boolean;
  /** True on wide tablet landscape (width >= 900 && landscape) */
  isLargeTablet: boolean;
  /** Centered max-width for auth/onboarding forms on tablet */
  authContentMaxWidth: number;
}

export function useResponsiveLayout(): ResponsiveLayout {
  const { width, height } = useWindowDimensions();
  const isLandscape = width > height;
  const isTablet = width >= 768;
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
