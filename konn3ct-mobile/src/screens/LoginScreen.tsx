import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Alert,
  Image,
  Animated,
  Platform,
  Dimensions,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';
import { useAuthStore } from '../store/useAuthStore';
import { apiClient, IS_DEV } from '../api/client';
import { isAccountMarkedDeleted } from '../api/profile';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useNavigation, useRoute } from '@react-navigation/native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as LocalAuthentication from 'expo-local-authentication';
import * as SecureStore from '../store/secureStore';
import { Fingerprint, Eye, EyeOff, Mail, Lock, Building2, Smartphone, ShieldCheck, ArrowLeft } from 'lucide-react-native';
import { APP_CONFIG, APP_LOGO } from '../config/appConfig';
import { AuthBackdrop, AUTH_COLORS } from '../components/auth/AuthBackdrop';

const COLORS = {
  pageBg: AUTH_COLORS.bgMid,
  brandBlue: AUTH_COLORS.brandNavy,
  brandBlueDark: '#001D5C',
  brandGreen: AUTH_COLORS.brandGreen,
  textPrimary: AUTH_COLORS.textPrimary,
  textSecondary: AUTH_COLORS.textSecondary,
  textMuted: AUTH_COLORS.textMuted,
  inputBorder: AUTH_COLORS.border,
  inputFocus: AUTH_COLORS.brandGreen,
  dangerBg: AUTH_COLORS.dangerBg,
  danger: AUTH_COLORS.danger,
  successBg: AUTH_COLORS.successBg,
  success: AUTH_COLORS.success,
  white: AUTH_COLORS.white,
};

export default function LoginScreen() {
  const navigation = useNavigation<any>();
  const insets = useSafeAreaInsets();
  const route = useRoute<any>();

  // Standard fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mda, setMda] = useState(''); // MDA = tenantId (gov1 only)

  // 2FA state (gov1 only)
  const [twoFAPending, setTwoFAPending] = useState(false);
  // 'select' = choosing method, 'enter' = typing code
  const [twoFAStep, setTwoFAStep] = useState<'select' | 'enter'>('select');
  const [twoFAMedium, setTwoFAMedium] = useState('EMAIL');
  const [availableMediums, setAvailableMediums] = useState<string[]>(['EMAIL']);
  const [otpCode, setOtpCode] = useState('');
  const [twoFALoading, setTwoFALoading] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const [isBiometricSupported, setIsBiometricSupported] = useState(false);
  const [hasSavedCredentials, setHasSavedCredentials] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(false);

  const [emailFocused, setEmailFocused] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);
  const [otpFocused, setOtpFocused] = useState(false);
  const [mdaFocused, setMdaFocused] = useState(false);

  const { login } = useAuthStore();

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 600, useNativeDriver: true }),
      Animated.timing(slideAnim, { toValue: 0, duration: 600, useNativeDriver: true }),
    ]).start();
  }, []);

  useEffect(() => {
    if (route.params?.successMessage) {
      setError('');
      setSuccess(route.params.successMessage);
      navigation.setParams({ successMessage: undefined });
    }
  }, [route.params?.successMessage]);

  useEffect(() => {
    const initApp = async () => {
      try {
        const savedEmail = await AsyncStorage.getItem('@konn3ct_email');
        if (savedEmail) { setEmail(savedEmail); setRememberMe(true); }

        const compatible = await LocalAuthentication.hasHardwareAsync();
        const enrolled = await LocalAuthentication.isEnrolledAsync();
        setIsBiometricSupported(compatible && enrolled);

        // Use the dedicated biometric token (never cleared on logout)
        // so the button stays available even after the user logs out.
        const biometricToken = await SecureStore.getItemAsync('konn3ct_biometric_token');
        if (biometricToken) setHasSavedCredentials(true);
      } catch (e) {
        console.error('Init error:', e);
      }
    };
    initApp();
  }, []);

  // ── Finalise login after receiving token ─────────────────────────────────────
  const finaliseLogin = async (token: string, userData: any) => {
    const userObj = {
      id: String(userData?.id || 'unknown-id'),
      email: userData?.email || email,
      name: userData?.firstname
        ? `${userData.lastname || ''} ${userData.firstname}`.trim()
        : (userData?.name || email.split('@')[0]),
      role: userData?.roles?.[0]?.name || userData?.role || undefined,
      plan: userData?.user_plan?.id ?? userData?.plan,
      subscription: userData?.subscription ?? null,
      user_plan: userData?.user_plan ?? null,
    };

    if (rememberMe) {
      await AsyncStorage.setItem('@konn3ct_email', email);
    } else {
      await AsyncStorage.removeItem('@konn3ct_email');
    }

    await SecureStore.setItemAsync('konn3ct_token', token);
    await SecureStore.setItemAsync('konn3ct_user', JSON.stringify(userObj));
    // konn3ct_biometric_token is a persistent copy kept for biometric re-login.
    // It is intentionally NOT deleted on logout so the biometric button remains
    // available the next time the user opens the login screen.
    await SecureStore.setItemAsync('konn3ct_biometric_token', token);
    await SecureStore.setItemAsync('konn3ct_biometric_user', JSON.stringify(userObj));
    login(userObj, token);
  };

  // ── Standard konn3ct login ───────────────────────────────────────────────────
  const handleKonn3ctLogin = async () => {
    if (!email || !password) { setError('Please fill in all fields'); return; }
    setLoading(true); setError(''); setSuccess('');
    try {
      if (await isAccountMarkedDeleted(email)) {
        setError('This account has been permanently deleted.');
        return;
      }
      const endpoint = IS_DEV ? '/login' : '/auth/login';
      const payload = IS_DEV ? { username: email, password } : { email, password };
      const response = await apiClient.post(endpoint, payload);
      const resData = response.data;
      const isSuccess = IS_DEV
        ? (resData?.success && resData?.token)
        : (resData?.token);

      if (isSuccess) {
        const rawUser = IS_DEV ? (resData.data || {}) : (resData.user || {});
        const userData = {
          ...rawUser,
          ...(resData.user_plan && !rawUser.user_plan ? { user_plan: resData.user_plan } : {}),
        };
        await finaliseLogin(resData.token, userData);
      } else {
        setError(resData?.message || 'Login failed. Please try again.');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || err.response?.data?.error || err.message || 'Failed to login. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // ── 1Gov login (step 1) ──────────────────────────────────────────────────────
  const handleGovLogin = async () => {
    if (!mda || !email || !password) { setError('Please fill in all fields'); return; }
    setLoading(true); setError(''); setSuccess('');
    try {
      const response = await apiClient.post('/1gov/login', {
        tenantId: mda.trim(),
        username: email,
        password,
      });
      const resData = response.data;

      if (!resData?.success) {
        setError(resData?.message || 'Login failed. Please check your credentials.');
        return;
      }

      await AsyncStorage.setItem('@1gov_mda', mda.trim());

      // 2FA required
      if (resData.twoFactorAuth) {
        const defaultMedium = resData.twoFactorMedium || 'EMAIL';
        // Parse comma-separated list of available mediums e.g. "AUTHENTICATOR_APP,EMAIL"
        const mediumsRaw: string = resData.twoFactorMediums || defaultMedium;
        const parsedMediums = mediumsRaw.split(',').map((m: string) => m.trim()).filter(Boolean);
        const mediums = parsedMediums.length > 0 ? parsedMediums : [defaultMedium];

        setAvailableMediums(mediums);
        setTwoFAMedium(defaultMedium);

        if (mediums.length > 1) {
          // Multiple methods available — let user choose
          setTwoFAStep('select');
          setTwoFAPending(true);
          setSuccess('');
        } else {
          // Only one method — go straight to code entry
          setTwoFAStep('enter');
          setTwoFAPending(true);
          if (defaultMedium === 'EMAIL') {
            setSuccess('A verification code has been sent to your email.');
          }
        }
        return;
      }

      // No 2FA — login directly
      if (resData.token) {
        await finaliseLogin(resData.token, resData.data);
      } else {
        setError('Login failed. No token received.');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Failed to login. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  // ── 1Gov 2FA: user selects method ─────────────────────────────────────────
  const handleSelectMedium = (medium: string) => {
    setTwoFAMedium(medium);
    setOtpCode('');
    setError('');
    setSuccess(medium === 'EMAIL' ? 'A verification code has been sent to your email.' : '');
    setTwoFAStep('enter');
  };

  // ── 1Gov 2FA verification (step 2) ──────────────────────────────────────────
  const handleGovTwoFactor = async () => {
    const minLength = twoFAMedium === 'AUTHENTICATOR_APP' ? 6 : 4;
    if (!otpCode || otpCode.length < minLength) {
      setError(`Please enter the ${twoFAMedium === 'AUTHENTICATOR_APP' ? '6-digit' : 'verification'} code.`);
      return;
    }
    setTwoFALoading(true); setError(''); setSuccess('');
    try {
      const response = await apiClient.post('/1gov/login/2fa', {
        tenantId: mda.trim(),
        username: email,
        otpCode,
        authType: twoFAMedium,
      });
      const resData = response.data;
      if (resData?.success && resData?.token) {
        await finaliseLogin(resData.token, resData.data);
      } else {
        setError(resData?.message || 'Verification failed. Please try again.');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || err.message || 'Verification failed.');
    } finally {
      setTwoFALoading(false);
    }
  };

  const handleLogin = APP_CONFIG.GOV_LOGIN ? handleGovLogin : handleKonn3ctLogin;

  // ── Biometric ────────────────────────────────────────────────────────────────
  const handleBiometricLogin = async () => {
    try {
      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: `Login to ${APP_CONFIG.APP_NAME}`,
        fallbackLabel: 'Use Password',
      });
      if (result.success) {
        // Read from the persistent biometric store (survives logout)
        const savedToken = await SecureStore.getItemAsync('konn3ct_biometric_token');
        const savedUserStr = await SecureStore.getItemAsync('konn3ct_biometric_user');
        if (savedToken && savedUserStr) {
          const parsed = JSON.parse(savedUserStr);
          // Coerce id to string — old saves may have stored a numeric id from the API
          const safeUser = {
            id: String(parsed?.id || 'unknown-id'),
            email: parsed?.email || '',
            name: parsed?.name || parsed?.email || 'User',
            plan: parsed?.plan,
            subscription: parsed?.subscription ?? null,
            user_plan: parsed?.user_plan ?? null,
          };
          // Restore the session token so API calls work
          await SecureStore.setItemAsync('konn3ct_token', savedToken);
          await SecureStore.setItemAsync('konn3ct_user', savedUserStr);
          login(safeUser, savedToken);
        } else {
          Alert.alert('Error', 'No saved credentials found. Please login with password first.');
        }
      }
    } catch (err) {
      console.error('Biometric error:', err);
      Alert.alert('Error', 'Biometric authentication failed. Please try again.');
    }
  };

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('Welcome');
    }
  };

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <View style={styles.pageContainer}>
      <AuthBackdrop />

      {/* Minimal Top Navigation Bar */}
      <View style={[styles.topBar, { paddingTop: Math.max(insets.top + 8, 28) }]}>
        <TouchableOpacity
          style={styles.backBtn}
          onPress={handleBack}
          activeOpacity={0.75}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          testID="login-back-button"
        >
          <ArrowLeft size={20} color={COLORS.textPrimary} strokeWidth={2.2} />
        </TouchableOpacity>
        <Image source={APP_LOGO} style={styles.topLogo} resizeMode="contain" />
        <View style={styles.topBarSpacer} />
      </View>

      <KeyboardAwareScrollView
        style={[styles.scrollView, { marginBottom: insets.bottom }]}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="none"
        showsVerticalScrollIndicator={false}
        enableOnAndroid={true}
        scrollEnabled={true}
        extraScrollHeight={Platform.OS === 'ios' ? 60 : 80}
      >
        <Animated.View style={[styles.headingBlock, { opacity: fadeAnim }]}>
          <Text style={styles.title}>{twoFAPending ? 'Verify Identity' : 'Welcome back'}</Text>
          <Text style={styles.subtitle}>
            {twoFAPending
              ? 'Complete two-factor verification to access your account.'
              : `Sign in to your ${APP_CONFIG.APP_NAME} workspace to host or join meetings.`}
          </Text>
          {APP_CONFIG.GOV_LOGIN && !twoFAPending && (
            <View style={styles.oneGovBadgeWrap} testID="onegov-cloud-badge">
              <Image
                source={require('../../assets/1gov-cloud-logo.webp')}
                style={styles.oneGovBadgeImage}
                resizeMode="contain"
              />
            </View>
          )}
        </Animated.View>

        <Animated.View
          style={[styles.formCard, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}
        >
          {/* Error */}
          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          {/* Success */}
          {success ? (
            <View style={styles.successBox}>
              <Text style={styles.successText}>{success}</Text>
            </View>
          ) : null}

          {/* ── 2FA Pending (gov1 only) ── */}
          {twoFAPending ? (
            <>
              {twoFAStep === 'select' ? (
                /* ── Step 1: Choose 2FA Method ── */
                <>
                  <View style={styles.twoFAHeaderRow}>
                    <ShieldCheck color={COLORS.brandGreen} size={28} />
                    <Text style={styles.twoFATitle}>Two-Factor Authentication</Text>
                  </View>
                  <Text style={styles.twoFAHint}>
                    Your account has 2FA enabled. Choose how you'd like to verify your identity.
                  </Text>

                  {availableMediums.includes('AUTHENTICATOR_APP') && (
                    <TouchableOpacity
                      style={styles.methodCard}
                      onPress={() => handleSelectMedium('AUTHENTICATOR_APP')}
                      activeOpacity={0.8}
                      testID="select-authenticator-app"
                    >
                      <View style={styles.methodCardIcon}>
                        <Smartphone color={COLORS.brandGreen} size={24} />
                      </View>
                      <View style={styles.methodCardText}>
                        <Text style={styles.methodCardTitle}>Gov OTP</Text>
                        <Text style={styles.methodCardDesc}>Use the 6-digit code from your Gov OTP app</Text>
                      </View>
                    </TouchableOpacity>
                  )}

                  {availableMediums.includes('EMAIL') && (
                    <TouchableOpacity
                      style={styles.methodCard}
                      onPress={() => handleSelectMedium('EMAIL')}
                      activeOpacity={0.8}
                      testID="select-email-2fa"
                    >
                      <View style={styles.methodCardIcon}>
                        <Mail color={COLORS.brandGreen} size={24} />
                      </View>
                      <View style={styles.methodCardText}>
                        <Text style={styles.methodCardTitle}>Email</Text>
                        <Text style={styles.methodCardDesc}>Receive a verification code sent to your registered email address</Text>
                      </View>
                    </TouchableOpacity>
                  )}

                  <TouchableOpacity
                    style={styles.backToLoginBtn}
                    onPress={() => { setTwoFAPending(false); setOtpCode(''); setError(''); setSuccess(''); }}
                    testID="back-to-login-button"
                  >
                    <Text style={styles.backToLoginText}>← Back to Login</Text>
                  </TouchableOpacity>
                </>
              ) : (
                /* ── Step 2: Enter Code ── */
                <>
                  <View style={styles.twoFAHeaderRow}>
                    {twoFAMedium === 'AUTHENTICATOR_APP'
                      ? <Smartphone color={COLORS.brandGreen} size={24} />
                      : <Mail color={COLORS.brandGreen} size={24} />}
                    <Text style={styles.twoFAMethodLabel}>
                      {twoFAMedium === 'AUTHENTICATOR_APP' ? 'Gov OTP' : 'Email Verification'}
                    </Text>
                  </View>

                  <Text style={styles.twoFAHint}>
                    {twoFAMedium === 'AUTHENTICATOR_APP'
                      ? 'Open your Gov OTP app and enter the 6-digit code shown for this account.'
                      : 'Enter the verification code sent to your email address.'}
                  </Text>

                  <View style={styles.fieldContainer}>
                    <Text style={styles.label}>Verification Code</Text>
                    <View style={[styles.inputWrapper, otpFocused && styles.inputWrapperFocused]}>
                      <TextInput
                        style={[styles.input, { textAlign: 'center', letterSpacing: 6, fontSize: 20 }]}
                        placeholder={twoFAMedium === 'AUTHENTICATOR_APP' ? '000000' : '------'}
                        placeholderTextColor={COLORS.textMuted}
                        value={otpCode}
                        onChangeText={setOtpCode}
                        keyboardType="number-pad"
                        maxLength={twoFAMedium === 'AUTHENTICATOR_APP' ? 6 : 8}
                        onFocus={() => setOtpFocused(true)}
                        onBlur={() => setOtpFocused(false)}
                        autoFocus
                      />
                    </View>
                  </View>

                  <TouchableOpacity
                    style={[styles.loginButton, twoFALoading && styles.loginButtonDisabled]}
                    onPress={handleGovTwoFactor}
                    disabled={twoFALoading}
                    activeOpacity={0.85}
                    testID="verify-code-button"
                  >
                    {twoFALoading ? <ActivityIndicator color={COLORS.white} style={styles.spinner} /> : null}
                    <Text style={styles.loginButtonText}>
                      {twoFALoading ? 'Verifying...' : 'Verify Code'}
                    </Text>
                  </TouchableOpacity>

                  {/* Go back to method selection if multiple methods are available */}
                  {availableMediums.length > 1 && (
                    <TouchableOpacity
                      style={styles.backToLoginBtn}
                      onPress={() => { setTwoFAStep('select'); setOtpCode(''); setError(''); setSuccess(''); }}
                      testID="back-to-method-select-button"
                    >
                      <Text style={styles.backToLoginText}>← Choose a different method</Text>
                    </TouchableOpacity>
                  )}

                  <TouchableOpacity
                    style={[styles.backToLoginBtn, availableMediums.length > 1 && { marginTop: 0 }]}
                    onPress={() => { setTwoFAPending(false); setOtpCode(''); setError(''); setSuccess(''); }}
                    testID="back-to-login-button"
                  >
                    <Text style={[styles.backToLoginText, { color: COLORS.textMuted }]}>← Back to Login</Text>
                  </TouchableOpacity>
                </>
              )}
            </>
          ) : (
            <>
              {/* ── MDA Field (gov1 only) ── */}
              {APP_CONFIG.GOV_LOGIN && (
                <View style={styles.fieldContainer}>
                  <Text style={styles.label}>MDA</Text>
                  <View style={[styles.inputWrapper, mdaFocused && styles.inputWrapperFocused]}>
                    <Building2
                      color={mdaFocused ? COLORS.inputFocus : COLORS.textMuted}
                      size={18}
                      style={styles.inputIcon}
                    />
                    <TextInput
                      style={styles.input}
                      placeholder="Enter your MDA"
                      placeholderTextColor={COLORS.textMuted}
                      value={mda}
                      onChangeText={setMda}
                      autoCapitalize="none"
                      autoCorrect={false}
                      onFocus={() => setMdaFocused(true)}
                      onBlur={() => setMdaFocused(false)}
                      testID="mda-input"
                    />
                    <Text style={styles.mdaSuffix} testID="mda-domain-suffix">
                      .gov.ng
                    </Text>
                  </View>
                </View>
              )}

              {/* ── Email Field ── */}
              <View style={styles.fieldContainer}>
                <Text style={styles.label}>Email</Text>
                <View style={[styles.inputWrapper, emailFocused && styles.inputWrapperFocused]}>
                  <Mail
                    color={emailFocused ? COLORS.inputFocus : COLORS.textMuted}
                    size={18}
                    style={styles.inputIcon}
                  />
                  <TextInput
                    style={styles.input}
                    placeholder={APP_CONFIG.GOV_LOGIN ? 'Your@email.com' : 'Demo@email.com'}
                    placeholderTextColor={COLORS.textMuted}
                    value={email}
                    onChangeText={setEmail}
                    autoCapitalize="none"
                    keyboardType="email-address"
                    onFocus={() => setEmailFocused(true)}
                    onBlur={() => setEmailFocused(false)}
                    testID="email-input"
                  />
                </View>
              </View>

              {/* ── Password Field ── */}
              <View style={styles.fieldContainer}>
                <Text style={styles.label}>Password</Text>
                <View style={[styles.inputWrapper, passwordFocused && styles.inputWrapperFocused]}>
                  <Lock
                    color={passwordFocused ? COLORS.inputFocus : COLORS.textMuted}
                    size={18}
                    style={styles.inputIcon}
                  />
                  <TextInput
                    style={styles.input}
                    placeholder="Enter your password"
                    placeholderTextColor={COLORS.textMuted}
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry={!showPassword}
                    onFocus={() => setPasswordFocused(true)}
                    onBlur={() => setPasswordFocused(false)}
                    testID="password-input"
                  />
                  <TouchableOpacity
                    onPress={() => setShowPassword(!showPassword)}
                    style={styles.eyeButton}
                    hitSlop={{ top: 15, bottom: 15, left: 15, right: 15 }}
                    testID="toggle-password-visibility"
                  >
                    {showPassword
                      ? <EyeOff color={COLORS.textMuted} size={18} />
                      : <Eye color={COLORS.textMuted} size={18} />}
                  </TouchableOpacity>
                </View>
              </View>

              {/* ── Options Row (Forgot Password) ── */}
              <View style={[styles.optionsRow, { justifyContent: 'flex-end' }]}>
                {APP_CONFIG.SHOW_FORGOT_PASSWORD && (
                  <TouchableOpacity
                    hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    onPress={() => navigation.navigate('ForgotPassword', { email: email.trim() })}
                    testID="forgot-password-link"
                  >
                    <Text style={styles.forgotText}>Forgot Password?</Text>
                  </TouchableOpacity>
                )}
              </View>

              {/* ── Login Button ── */}
              <TouchableOpacity
                style={[styles.loginButton, loading && styles.loginButtonDisabled]}
                onPress={handleLogin}
                disabled={loading}
                activeOpacity={0.85}
                testID="login-button"
              >
                {loading ? <ActivityIndicator color={COLORS.white} style={styles.spinner} /> : null}
                <Text style={styles.loginButtonText}>
                  {loading ? 'Signing in...' : 'Login'}
                </Text>
              </TouchableOpacity>

              {/* ── Biometric ── */}
              {isBiometricSupported && hasSavedCredentials && (
                <TouchableOpacity
                  style={styles.biometricButton}
                  onPress={handleBiometricLogin}
                  activeOpacity={0.8}
                  testID="biometric-login-button"
                >
                  <Fingerprint color={COLORS.brandGreen} size={20} style={{ marginRight: 8 }} />
                  <Text style={styles.biometricButtonText}>Login with Biometrics</Text>
                </TouchableOpacity>
              )}
            </>
          )}
        </Animated.View>

        {/* Secondary Actions cleanly anchored below the centered card */}
        {!twoFAPending && (
          <Animated.View style={[styles.belowCardFooter, { opacity: fadeAnim }]}>
            {APP_CONFIG.SHOW_SIGNUP_LINK && (
              <View style={styles.footerRow}>
                <Text style={styles.footerText}>Don't have an Account? </Text>
                <TouchableOpacity
                  hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                  onPress={() => navigation.navigate('Signup')}
                  testID="signup-link"
                >
                  <Text style={styles.signUpText}>Sign up</Text>
                </TouchableOpacity>
              </View>
            )}

            <View style={styles.footerRow}>
              <Text style={styles.footerText}>Just want to join a meeting? </Text>
              <TouchableOpacity
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                onPress={() => navigation.navigate('GuestJoin')}
                testID="guest-link"
              >
                <Text style={styles.signUpText}>Join as Guest</Text>
              </TouchableOpacity>
            </View>
          </Animated.View>
        )}
      </KeyboardAwareScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  pageContainer: { flex: 1, backgroundColor: COLORS.pageBg },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 8,
    zIndex: 10,
  },
  backBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: AUTH_COLORS.surface,
    borderWidth: 1,
    borderColor: AUTH_COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  topLogo: { height: 32, width: 120 },
  topBarSpacer: { width: 40 },
  scrollView: { flex: 1 },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingTop: 12,
    paddingBottom: 44,
    paddingHorizontal: 20,
  },
  headingBlock: {
    alignItems: 'center',
    marginBottom: 22,
    paddingHorizontal: 8,
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
  },
  formCard: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    backgroundColor: AUTH_COLORS.surface,
    borderRadius: 22,
    paddingHorizontal: 20,
    paddingTop: 24,
    paddingBottom: 20,
    borderWidth: 1,
    borderColor: AUTH_COLORS.border,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.05,
    shadowRadius: 14,
    elevation: 2,
  },
  belowCardFooter: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
    marginTop: 18,
    gap: 2,
  },
  title: { fontSize: 27, fontWeight: '800', color: COLORS.textPrimary, letterSpacing: -0.5, marginBottom: 6, textAlign: 'center' },
  subtitle: { fontSize: 13.5, color: COLORS.textSecondary, lineHeight: 20, textAlign: 'center', maxWidth: 300 },
  oneGovBadgeWrap: {
    marginTop: 14,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: 'rgba(255, 255, 255, 0.78)',
    borderWidth: 1,
    borderColor: 'rgba(20, 83, 45, 0.10)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  oneGovBadgeImage: {
    width: 176,
    height: 38,
  },
  errorBox: {
    backgroundColor: COLORS.dangerBg,
    borderWidth: 1,
    borderColor: AUTH_COLORS.dangerBorder,
    padding: 12, borderRadius: 12, marginBottom: 16,
  },
  errorText: { color: COLORS.danger, fontSize: 13, fontWeight: '500' },
  successBox: {
    backgroundColor: COLORS.successBg,
    borderWidth: 1,
    borderColor: AUTH_COLORS.successBorder,
    padding: 12, borderRadius: 12, marginBottom: 16,
  },
  successText: { color: COLORS.success, fontSize: 13, fontWeight: '600' },
  twoFAHint: {
    fontSize: 13.5, color: COLORS.textSecondary,
    textAlign: 'center', marginBottom: 20, lineHeight: 20,
  },
  twoFAHeaderRow: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    marginBottom: 10, gap: 8,
  },
  twoFATitle: {
    fontSize: 17, fontWeight: '700', color: COLORS.textPrimary,
  },
  twoFAMethodLabel: {
    fontSize: 15, fontWeight: '700', color: COLORS.brandGreen,
  },
  methodCard: {
    flexDirection: 'row', alignItems: 'center',
    borderWidth: 1.5, borderColor: COLORS.inputBorder,
    borderRadius: 14, padding: 14, marginBottom: 12,
    backgroundColor: AUTH_COLORS.inputBg,
  },
  methodCardIcon: {
    width: 44, height: 44, borderRadius: 12,
    backgroundColor: AUTH_COLORS.brandGreenSoft, alignItems: 'center', justifyContent: 'center',
    marginRight: 12,
  },
  methodCardText: { flex: 1 },
  methodCardTitle: {
    fontSize: 15, fontWeight: '700', color: COLORS.textPrimary, marginBottom: 2,
  },
  methodCardDesc: {
    fontSize: 12, color: COLORS.textSecondary, lineHeight: 17,
  },
  fieldContainer: { marginBottom: 16 },
  label: { color: COLORS.textPrimary, fontWeight: '600', fontSize: 13, marginBottom: 8 },
  inputWrapper: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: AUTH_COLORS.inputBg,
    borderWidth: 1.5, borderColor: COLORS.inputBorder,
    borderRadius: 14, paddingHorizontal: 14, height: 52,
  },
  inputWrapperFocused: {
    backgroundColor: AUTH_COLORS.inputBgFocused,
    borderColor: COLORS.inputFocus,
  },
  inputIcon: { marginRight: 10 },
  input: { flex: 1, fontSize: 15, color: COLORS.textPrimary, paddingVertical: 0 },
  eyeButton: { padding: 4 },
  mdaSuffix: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.brandGreen,
    paddingLeft: 8,
  },
  optionsRow: {
    flexDirection: 'row', justifyContent: 'space-between',
    alignItems: 'center', marginBottom: 18,
  },
  rememberBtn: { flexDirection: 'row', alignItems: 'center' },
  rememberText: { marginLeft: 8, fontSize: 13, color: COLORS.textPrimary, fontWeight: '600' },
  forgotText: { fontSize: 13, color: COLORS.brandGreen, fontWeight: '700' },
  loginButton: {
    backgroundColor: COLORS.brandGreen,
    borderRadius: 14, height: 54,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    shadowColor: COLORS.brandGreen,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.24, shadowRadius: 12,
    elevation: 4, marginBottom: 12,
  },
  loginButtonDisabled: { opacity: 0.7 },
  loginButtonText: { color: COLORS.white, fontWeight: '700', fontSize: 16, letterSpacing: 0.2 },
  spinner: { marginRight: 10 },
  biometricButton: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    height: 52, borderRadius: 14, borderWidth: 1.5,
    borderColor: COLORS.inputBorder, backgroundColor: AUTH_COLORS.inputBg,
    marginBottom: 12,
  },
  biometricButtonText: { color: COLORS.brandGreen, fontWeight: '700', fontSize: 15 },
  footerRow: {
    flexDirection: 'row', justifyContent: 'center', alignItems: 'center',
    marginTop: 6, paddingVertical: 6,
  },
  footerText: { color: COLORS.textSecondary, fontSize: 14 },
  signUpText: { color: COLORS.brandGreen, fontWeight: '700', fontSize: 14 },
  backToLoginBtn: { alignItems: 'center', paddingVertical: 10 },
  backToLoginText: { color: COLORS.brandGreen, fontWeight: '600', fontSize: 14 },
});