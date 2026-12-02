import React, { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  StyleSheet,
  Image,
  Animated,
  Platform,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import {
  Mail,
  Lock,
  KeyRound,
  Eye,
  EyeOff,
  ArrowLeft,
  ShieldCheck,
} from 'lucide-react-native';
import { apiClient } from '../api/client';
import { APP_LOGO } from '../config/appConfig';
import { AuthBackdrop, AUTH_COLORS } from '../components/auth/AuthBackdrop';

export default function ForgotPasswordScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();

  const initialEmail =
    typeof route.params?.email === 'string' ? route.params.email.trim() : '';

  const [step, setStep] = useState<'request' | 'reset'>('request');
  const [email, setEmail] = useState(initialEmail);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [focused, setFocused] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(20)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 500,
        useNativeDriver: true,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 500,
        useNativeDriver: true,
      }),
    ]).start();
  }, []);

  const handleBack = () => {
    if (step === 'reset') {
      setStep('request');
      setError('');
      setSuccess('');
      return;
    }
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('Login');
    }
  };

  const handleRequestCode = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setError('Please enter your registered email address.');
      return;
    }

    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const response = await apiClient.post('/forgot-password-request', {
        emailphone: trimmedEmail,
        type: 'email',
      });
      const resData = response.data;
      if (resData?.success) {
        setSuccess(
          resData.message ||
            'A verification code has been sent to your email address.',
        );
        setStep('reset');
      } else {
        setError(
          resData?.message ||
            'Unable to send reset code. Please verify your email address.',
        );
      }
    } catch (err: any) {
      const serverMsg =
        err.response?.data?.message ||
        err.response?.data?.error ||
        err.message ||
        'Failed to request password reset. Please try again.';
      setError(serverMsg);
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async () => {
    const trimmedEmail = email.trim();
    const trimmedCode = code.trim();

    if (!trimmedCode || trimmedCode.length < 4) {
      setError('Please enter the verification code sent to your email.');
      return;
    }
    if (!password || password.length < 8) {
      setError('New password must be at least 8 characters.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setLoading(true);
    setError('');
    setSuccess('');

    try {
      const response = await apiClient.post('/forgot-password', {
        emailphone: trimmedEmail,
        code: trimmedCode,
        password,
        type: 'email',
      });
      const resData = response.data;
      if (resData?.success) {
        navigation.navigate('Login', {
          successMessage:
            resData.message ||
            'Password reset successfully. Please sign in with your new password.',
        });
      } else {
        setError(
          resData?.message ||
            'Verification code did not match or has expired. Please try again.',
        );
      }
    } catch (err: any) {
      const serverMsg =
        err.response?.data?.message ||
        err.response?.data?.error ||
        err.message ||
        'Failed to reset password. Please try again.';
      setError(serverMsg);
    } finally {
      setLoading(false);
    }
  };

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
          testID="forgot-back-button"
        >
          <ArrowLeft size={20} color={AUTH_COLORS.textPrimary} strokeWidth={2.2} />
        </TouchableOpacity>
        <Image source={APP_LOGO} style={styles.topLogo} resizeMode="contain" />
        <View style={styles.topBarSpacer} />
      </View>

      <KeyboardAwareScrollView
        style={[styles.scrollView, { marginBottom: insets.bottom }]}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        enableOnAndroid
        extraScrollHeight={Platform.OS === 'ios' ? 60 : 80}
      >
        <Animated.View
          style={[
            styles.centerColumn,
            { opacity: fadeAnim, transform: [{ translateY: slideAnim }] },
          ]}
        >
          {/* Centered Icon + Heading */}
          <View style={styles.headingBlock}>
            <View style={styles.iconBadge}>
              {step === 'request' ? (
                <KeyRound size={24} color={AUTH_COLORS.brandGreen} strokeWidth={2.2} />
              ) : (
                <ShieldCheck size={24} color={AUTH_COLORS.brandGreen} strokeWidth={2.2} />
              )}
            </View>
            <Text style={styles.title}>
              {step === 'request' ? 'Forgot password?' : 'Reset your password'}
            </Text>
            <Text style={styles.subtitle}>
              {step === 'request'
                ? 'Enter the email associated with your account and we will send a reset code.'
                : `Enter the code sent to ${email.trim()} and choose a new password.`}
            </Text>
          </View>

          {/* Centered Form Card */}
          <View style={styles.formCard}>
            {error ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            {success ? (
              <View style={styles.successBox}>
                <Text style={styles.successText}>{success}</Text>
              </View>
            ) : null}

            {step === 'request' ? (
              <>
                <View style={styles.fieldContainer}>
                  <Text style={styles.label}>Email Address</Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      focused === 'email' && styles.inputWrapperFocused,
                    ]}
                  >
                    <Mail
                      color={
                        focused === 'email'
                          ? AUTH_COLORS.brandGreen
                          : AUTH_COLORS.textMuted
                      }
                      size={18}
                      style={styles.inputIcon}
                    />
                    <TextInput
                      style={styles.input}
                      placeholder="Enter your registered email"
                      placeholderTextColor={AUTH_COLORS.textMuted}
                      value={email}
                      onChangeText={setEmail}
                      autoCapitalize="none"
                      keyboardType="email-address"
                      returnKeyType="send"
                      onSubmitEditing={handleRequestCode}
                      onFocus={() => setFocused('email')}
                      onBlur={() => setFocused(null)}
                      testID="forgot-email-input"
                    />
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.primaryButton, loading && styles.buttonDisabled]}
                  onPress={handleRequestCode}
                  disabled={loading}
                  activeOpacity={0.86}
                  testID="forgot-request-button"
                >
                  {loading ? (
                    <ActivityIndicator
                      color={AUTH_COLORS.white}
                      style={styles.spinner}
                    />
                  ) : null}
                  <Text style={styles.primaryButtonText}>
                    {loading ? 'Sending Code...' : 'Send Reset Code'}
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                {/* Reset Code */}
                <View style={styles.fieldContainer}>
                  <View style={styles.labelRow}>
                    <Text style={styles.label}>Verification Code</Text>
                    <TouchableOpacity
                      onPress={handleRequestCode}
                      disabled={loading}
                      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                      testID="forgot-resend-button"
                    >
                      <Text style={styles.resendText}>Resend code</Text>
                    </TouchableOpacity>
                  </View>
                  <View
                    style={[
                      styles.inputWrapper,
                      focused === 'code' && styles.inputWrapperFocused,
                    ]}
                  >
                    <TextInput
                      style={[styles.input, styles.codeInput]}
                      placeholder="0000"
                      placeholderTextColor={AUTH_COLORS.textMuted}
                      value={code}
                      onChangeText={setCode}
                      keyboardType="number-pad"
                      maxLength={6}
                      textAlign="center"
                      onFocus={() => setFocused('code')}
                      onBlur={() => setFocused(null)}
                      testID="forgot-code-input"
                    />
                  </View>
                </View>

                {/* New Password */}
                <View style={styles.fieldContainer}>
                  <Text style={styles.label}>New Password</Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      focused === 'password' && styles.inputWrapperFocused,
                    ]}
                  >
                    <Lock
                      color={
                        focused === 'password'
                          ? AUTH_COLORS.brandGreen
                          : AUTH_COLORS.textMuted
                      }
                      size={18}
                      style={styles.inputIcon}
                    />
                    <TextInput
                      style={styles.input}
                      placeholder="Min. 8 characters"
                      placeholderTextColor={AUTH_COLORS.textMuted}
                      value={password}
                      onChangeText={setPassword}
                      secureTextEntry={!showPassword}
                      onFocus={() => setFocused('password')}
                      onBlur={() => setFocused(null)}
                      testID="forgot-password-input"
                    />
                    <TouchableOpacity
                      onPress={() => setShowPassword((v) => !v)}
                      style={styles.eyeButton}
                      hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                    >
                      {showPassword ? (
                        <EyeOff color={AUTH_COLORS.textMuted} size={18} />
                      ) : (
                        <Eye color={AUTH_COLORS.textMuted} size={18} />
                      )}
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Confirm New Password */}
                <View style={styles.fieldContainer}>
                  <Text style={styles.label}>Confirm New Password</Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      focused === 'confirm' && styles.inputWrapperFocused,
                    ]}
                  >
                    <Lock
                      color={
                        focused === 'confirm'
                          ? AUTH_COLORS.brandGreen
                          : AUTH_COLORS.textMuted
                      }
                      size={18}
                      style={styles.inputIcon}
                    />
                    <TextInput
                      style={styles.input}
                      placeholder="Re-enter new password"
                      placeholderTextColor={AUTH_COLORS.textMuted}
                      value={confirmPassword}
                      onChangeText={setConfirmPassword}
                      secureTextEntry={!showConfirmPassword}
                      returnKeyType="done"
                      onSubmitEditing={handleResetPassword}
                      onFocus={() => setFocused('confirm')}
                      onBlur={() => setFocused(null)}
                      testID="forgot-confirm-password-input"
                    />
                    <TouchableOpacity
                      onPress={() => setShowConfirmPassword((v) => !v)}
                      style={styles.eyeButton}
                      hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                    >
                      {showConfirmPassword ? (
                        <EyeOff color={AUTH_COLORS.textMuted} size={18} />
                      ) : (
                        <Eye color={AUTH_COLORS.textMuted} size={18} />
                      )}
                    </TouchableOpacity>
                  </View>
                </View>

                <TouchableOpacity
                  style={[styles.primaryButton, loading && styles.buttonDisabled]}
                  onPress={handleResetPassword}
                  disabled={loading}
                  activeOpacity={0.86}
                  testID="forgot-reset-submit-button"
                >
                  {loading ? (
                    <ActivityIndicator
                      color={AUTH_COLORS.white}
                      style={styles.spinner}
                    />
                  ) : null}
                  <Text style={styles.primaryButtonText}>
                    {loading ? 'Resetting...' : 'Reset Password'}
                  </Text>
                </TouchableOpacity>
              </>
            )}
          </View>

          {/* Footer link back to Login */}
          <View style={styles.footerRow}>
            <Text style={styles.footerText}>Remember your password? </Text>
            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={() => navigation.navigate('Login')}
              testID="forgot-back-to-login-link"
            >
              <Text style={styles.footerLink}>Sign in</Text>
            </TouchableOpacity>
          </View>
        </Animated.View>
      </KeyboardAwareScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  pageContainer: {
    flex: 1,
    backgroundColor: AUTH_COLORS.bgMid,
  },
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
  topLogo: {
    height: 32,
    width: 120,
  },
  topBarSpacer: {
    width: 40,
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 40,
  },
  centerColumn: {
    width: '100%',
    maxWidth: 460,
    alignSelf: 'center',
  },
  headingBlock: {
    alignItems: 'center',
    marginBottom: 22,
    paddingHorizontal: 8,
  },
  iconBadge: {
    width: 52,
    height: 52,
    borderRadius: 16,
    backgroundColor: AUTH_COLORS.brandGreenSoft,
    borderWidth: 1,
    borderColor: AUTH_COLORS.brandGreenBorder,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 14,
  },
  title: {
    fontSize: 26,
    fontWeight: '800',
    color: AUTH_COLORS.textPrimary,
    letterSpacing: -0.5,
    marginBottom: 6,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: 13.5,
    color: AUTH_COLORS.textSecondary,
    lineHeight: 20,
    textAlign: 'center',
    maxWidth: 310,
  },
  formCard: {
    backgroundColor: AUTH_COLORS.surface,
    borderRadius: 22,
    paddingHorizontal: 20,
    paddingTop: 22,
    paddingBottom: 20,
    borderWidth: 1,
    borderColor: AUTH_COLORS.border,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.05,
    shadowRadius: 14,
    elevation: 2,
  },
  errorBox: {
    backgroundColor: AUTH_COLORS.dangerBg,
    borderWidth: 1,
    borderColor: AUTH_COLORS.dangerBorder,
    padding: 12,
    borderRadius: 12,
    marginBottom: 16,
  },
  errorText: {
    color: AUTH_COLORS.danger,
    fontSize: 13,
    fontWeight: '500',
  },
  successBox: {
    backgroundColor: AUTH_COLORS.successBg,
    borderWidth: 1,
    borderColor: AUTH_COLORS.successBorder,
    padding: 12,
    borderRadius: 12,
    marginBottom: 16,
  },
  successText: {
    color: AUTH_COLORS.success,
    fontSize: 13,
    fontWeight: '600',
  },
  fieldContainer: {
    marginBottom: 16,
  },
  labelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  label: {
    color: AUTH_COLORS.textPrimary,
    fontWeight: '600',
    fontSize: 13,
    marginBottom: 8,
  },
  resendText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: AUTH_COLORS.brandGreen,
    marginBottom: 8,
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: AUTH_COLORS.inputBg,
    borderWidth: 1.5,
    borderColor: AUTH_COLORS.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    height: 52,
  },
  inputWrapperFocused: {
    backgroundColor: AUTH_COLORS.inputBgFocused,
    borderColor: AUTH_COLORS.brandGreen,
  },
  inputIcon: {
    marginRight: 10,
  },
  input: {
    flex: 1,
    fontSize: 15,
    color: AUTH_COLORS.textPrimary,
    paddingVertical: 0,
  },
  codeInput: {
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 10,
  },
  eyeButton: {
    padding: 4,
  },
  primaryButton: {
    backgroundColor: AUTH_COLORS.brandGreen,
    borderRadius: 14,
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
    shadowColor: AUTH_COLORS.brandGreen,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.24,
    shadowRadius: 12,
    elevation: 4,
  },
  buttonDisabled: {
    opacity: 0.7,
  },
  primaryButtonText: {
    color: AUTH_COLORS.white,
    fontWeight: '700',
    fontSize: 16,
    letterSpacing: 0.2,
  },
  spinner: {
    marginRight: 10,
  },
  footerRow: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 22,
    paddingVertical: 4,
  },
  footerText: {
    color: AUTH_COLORS.textSecondary,
    fontSize: 14,
  },
  footerLink: {
    color: AUTH_COLORS.brandGreen,
    fontWeight: '700',
    fontSize: 14,
  },
});
