import React from 'react';
import { View, StyleSheet, StatusBar, useWindowDimensions } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Svg, { Path, Circle } from 'react-native-svg';

export const AUTH_COLORS = {
  bgTop: '#F8FBFF',
  bgMid: '#FFFFFF',
  bgBottom: '#EFFAF4',
  surface: '#FFFFFF',
  inputBg: '#F8FAFC',
  inputBgFocused: '#FFFFFF',
  border: '#E2E8F0',
  borderLight: '#EEF2F6',
  brandGreen: '#1A7A53',
  brandGreenDark: '#135E40',
  brandGreenSoft: '#ECFDF5',
  brandGreenBorder: '#A7F3D0',
  brandNavy: '#012E89',
  brandNavySoft: '#EFF6FF',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#94A3B8',
  danger: '#DC2626',
  dangerBg: '#FEF2F2',
  dangerBorder: '#FECACA',
  success: '#15803D',
  successBg: '#F0FDF4',
  successBorder: '#BBF7D0',
  darkStage: '#0F172A',
  darkStageSurface: '#1E293B',
  white: '#FFFFFF',
};

/**
 * Airy, splash-aligned ambient backdrop for all Konn3ct auth & onboarding screens.
 * Renders a crisp white-to-ice-blue/mint gradient with subtle curved orbital lines
 * so the dark navy Konn3ct wordmark always sits on a high-contrast light surface.
 */
export function AuthBackdrop() {
  const { width, height } = useWindowDimensions();
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" testID="auth-airy-backdrop">
      <StatusBar barStyle="dark-content" backgroundColor="transparent" translucent />
      <LinearGradient
        colors={[AUTH_COLORS.bgTop, AUTH_COLORS.bgMid, AUTH_COLORS.bgBottom]}
        locations={[0, 0.52, 1]}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={StyleSheet.absoluteFill}
      />
      <Svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        style={StyleSheet.absoluteFill}
      >
        {/* Top subtle orbital curves echoing the Connection Freedom splash screen */}
        <Path
          d={`M -40 ${height * 0.19} Q ${width * 0.48} ${height * 0.04} ${width + 40} ${height * 0.13}`}
          stroke="rgba(1, 46, 137, 0.11)"
          strokeWidth={1.25}
          fill="none"
        />
        <Path
          d={`M ${width * 0.18} -20 Q ${width * 0.66} ${height * 0.12} ${width + 30} ${height * 0.03}`}
          stroke="rgba(26, 122, 83, 0.14)"
          strokeWidth={1.25}
          fill="none"
        />
        {/* Accent orbital nodes positioned away from center headlines */}
        <Circle cx={width * 0.86} cy={height * 0.08} r={4} fill="#1A7A53" fillOpacity={0.7} />
        <Circle cx={width * 0.08} cy={height * 0.87} r={3.2} fill="#2563EB" fillOpacity={0.45} />

        {/* Bottom subtle orbital wave */}
        <Path
          d={`M -30 ${height * 0.84} Q ${width * 0.52} ${height * 0.96} ${width + 40} ${height * 0.78}`}
          stroke="rgba(26, 122, 83, 0.13)"
          strokeWidth={1.25}
          fill="none"
        />
        <Circle cx={width * 0.82} cy={height * 0.835} r={3.8} fill="#1A7A53" fillOpacity={0.65} />
      </Svg>
    </View>
  );
}
