import React, { useRef, useEffect } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Animated,
  Image,
  ScrollView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation } from '@react-navigation/native';
import {
  LogIn,
  Users,
  ChevronRight,
  Video,
  Sparkles,
  ShieldCheck,
} from 'lucide-react-native';
import { APP_CONFIG, APP_LOGO } from '../config/appConfig';
import { AuthBackdrop, AUTH_COLORS } from '../components/auth/AuthBackdrop';

const FEATURE_PILLS = [
  { icon: Video, label: 'HD Video' },
  ...(APP_CONFIG.SHOW_AI_INTELLIGENCE ? [{ icon: Sparkles, label: 'AI Summaries' }] : []),
  { icon: ShieldCheck, label: 'Encrypted' },
];

export default function WelcomeScreen() {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(24)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 550,
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 550,
        useNativeDriver: true,
      }),
    ]).start();
  }, []);

  return (
    <View style={styles.pageContainer}>
      <AuthBackdrop />

      <ScrollView
        showsVerticalScrollIndicator={false}
        bounces={false}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: Math.max(insets.top + 20, 44),
            paddingBottom: Math.max(insets.bottom + 28, 36),
          },
        ]}
      >
      {/* Top Brand Header on clean light canvas */}
      <Animated.View style={[styles.brandHeader, { opacity: fadeAnim }]}>
        <Image source={APP_LOGO} style={styles.logo} resizeMode="contain" />
        <View style={styles.taglinePill}>
          <View style={styles.taglineDot} />
          <Text style={styles.taglineText} maxFontSizeMultiplier={1.15}>Connection Freedom</Text>
        </View>
      </Animated.View>

      {/* Center Editorial Hero & Capability Anchor */}
      <Animated.View
        style={[
          styles.heroSection,
          { opacity: fadeAnim, transform: [{ translateY: slideAnim }] },
        ]}
      >
        <Text style={styles.heroTitle} maxFontSizeMultiplier={1.15}>
          Seamless meetings,{'\n'}
          <Text style={styles.heroTitleAccent} maxFontSizeMultiplier={1.15}>without limits.</Text>
        </Text>
        <Text style={styles.heroSubtitle} maxFontSizeMultiplier={1.15}>
          Host crystal-clear video meetings, collaborate in real time, or join
          instantly with a room ID.
        </Text>

        {/* Compact trust & feature strip */}
        <View style={styles.featureRow}>
          {FEATURE_PILLS.map(({ icon: Icon, label }) => (
            <View key={label} style={styles.featurePill}>
              <Icon size={14} color={AUTH_COLORS.brandGreen} strokeWidth={2.2} />
              <Text style={styles.featurePillText} maxFontSizeMultiplier={1.15}>{label}</Text>
            </View>
          ))}
        </View>
      </Animated.View>

      {/* Bottom Thumb-Friendly Action Dock */}
      <Animated.View
        style={[
          styles.actionDock,
          { opacity: fadeAnim, transform: [{ translateY: slideAnim }] },
        ]}
      >
        {/* Primary CTA: Sign In */}
        <TouchableOpacity
          style={styles.signInBtn}
          activeOpacity={0.86}
          onPress={() => navigation.navigate('Login')}
          testID="welcome-signin-button"
        >
          <View style={styles.signInIconBox}>
            <LogIn size={20} color={AUTH_COLORS.white} strokeWidth={2.2} />
          </View>
          <View style={styles.btnTextGroup}>
            <Text style={styles.signInBtnTitle} maxFontSizeMultiplier={1.15}>Sign In</Text>
            <Text style={styles.signInBtnSub} maxFontSizeMultiplier={1.15}>Access your workspace & rooms</Text>
          </View>
          <ChevronRight size={20} color="rgba(255,255,255,0.85)" strokeWidth={2.2} />
        </TouchableOpacity>

        {/* Secondary CTA: Join as Guest */}
        <TouchableOpacity
          style={styles.guestBtn}
          activeOpacity={0.86}
          onPress={() => navigation.navigate('GuestJoin')}
          testID="welcome-guest-button"
        >
          <View style={styles.guestIconBox}>
            <Users size={20} color={AUTH_COLORS.brandGreen} strokeWidth={2.2} />
          </View>
          <View style={styles.btnTextGroup}>
            <Text style={styles.guestBtnTitle} maxFontSizeMultiplier={1.15}>Join as Guest</Text>
            <Text style={styles.guestBtnSub} maxFontSizeMultiplier={1.15}>No account needed — enter a room ID</Text>
          </View>
          <ChevronRight size={20} color={AUTH_COLORS.textMuted} strokeWidth={2.2} />
        </TouchableOpacity>

        {/* Footer link */}
        {APP_CONFIG.SHOW_SIGNUP_LINK && (
          <View style={styles.footerRow}>
            <Text style={styles.footerNote} maxFontSizeMultiplier={1.15}>New to {APP_CONFIG.APP_NAME}? </Text>
            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={() => navigation.navigate('Signup')}
              testID="welcome-signup-link"
            >
              <Text style={styles.footerLink} maxFontSizeMultiplier={1.15}>Create an account</Text>
            </TouchableOpacity>
          </View>
        )}
      </Animated.View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  pageContainer: {
    flex: 1,
    backgroundColor: AUTH_COLORS.bgMid,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 24,
    justifyContent: 'space-between',
    gap: 20,
  },
  brandHeader: {
    alignItems: 'center',
    marginTop: 12,
  },
  logo: {
    height: 48,
    width: 176,
    marginBottom: 12,
  },
  taglinePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 5,
  },
  taglineDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: AUTH_COLORS.brandGreen,
  },
  taglineText: {
    fontSize: 12,
    fontWeight: '600',
    color: AUTH_COLORS.brandGreen,
    letterSpacing: 0.2,
  },

  heroSection: {
    alignItems: 'center',
    paddingHorizontal: 4,
  },
  heroTitle: {
    fontSize: 31,
    fontWeight: '800',
    color: AUTH_COLORS.textPrimary,
    textAlign: 'center',
    lineHeight: 38,
    letterSpacing: -0.6,
    marginBottom: 12,
  },
  heroTitleAccent: {
    color: AUTH_COLORS.brandGreen,
  },
  heroSubtitle: {
    fontSize: 14.5,
    color: AUTH_COLORS.textSecondary,
    textAlign: 'center',
    lineHeight: 22,
    maxWidth: 310,
    marginBottom: 24,
  },
  featureRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
  },
  featurePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: AUTH_COLORS.surface,
    borderWidth: 1,
    borderColor: AUTH_COLORS.border,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  featurePillText: {
    fontSize: 12,
    fontWeight: '600',
    color: AUTH_COLORS.textPrimary,
  },

  actionDock: {
    gap: 12,
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
  },
  signInBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: AUTH_COLORS.brandGreen,
    borderRadius: 16,
    paddingVertical: 15,
    paddingHorizontal: 16,
    shadowColor: AUTH_COLORS.brandGreen,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.24,
    shadowRadius: 14,
    elevation: 5,
  },
  signInIconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.18)',
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
  },
  guestBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: AUTH_COLORS.surface,
    borderRadius: 16,
    borderWidth: 1.5,
    borderColor: AUTH_COLORS.border,
    paddingVertical: 15,
    paddingHorizontal: 16,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 8,
    elevation: 2,
  },
  guestIconBox: {
    width: 42,
    height: 42,
    borderRadius: 12,
    backgroundColor: AUTH_COLORS.brandGreenSoft,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 14,
  },
  btnTextGroup: {
    flex: 1,
  },
  signInBtnTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: AUTH_COLORS.white,
    marginBottom: 2,
  },
  signInBtnSub: {
    fontSize: 12.5,
    color: 'rgba(255,255,255,0.82)',
  },
  guestBtnTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: AUTH_COLORS.textPrimary,
    marginBottom: 2,
  },
  guestBtnSub: {
    fontSize: 12.5,
    color: AUTH_COLORS.textSecondary,
  },

  footerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 8,
    paddingVertical: 4,
  },
  footerNote: {
    fontSize: 14,
    color: AUTH_COLORS.textSecondary,
  },
  footerLink: {
    fontSize: 14,
    color: AUTH_COLORS.brandGreen,
    fontWeight: '700',
  },
});
