import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Animated,
  Platform,
  Image,
  PermissionsAndroid,
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useNavigation, useRoute } from '@react-navigation/native';
import * as Clipboard from 'expo-clipboard';
import { LinearGradient } from 'expo-linear-gradient';
import {
  User,
  Mail,
  Hash,
  Mic,
  MicOff,
  Video,
  VideoOff,
  SwitchCamera,
  ArrowLeft,
  ClipboardPaste,
  Check,
} from 'lucide-react-native';
import { validateMeetingKv4 } from '../api/rooms';
import { getAttendeeToken } from '../api/edgeApi';
import { useAuthStore } from '../store/useAuthStore';
import { APP_LOGO } from '../config/appConfig';
import { AuthBackdrop, AUTH_COLORS } from '../components/auth/AuthBackdrop';

let RTCView: any = View;
let mediaDevices: any = null;
if (Platform.OS !== 'web') {
  try {
    const webrtc = require('react-native-webrtc');
    RTCView = webrtc.RTCView;
    mediaDevices = webrtc.mediaDevices;
  } catch {
    // Ignore when native WebRTC is unavailable (e.g., tests)
  }
}

function extractRoomIdFromInput(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const urlMatch = trimmed.match(/(?:\/join\/|\/meeting\/|konn3ct:\/\/(?:join|meeting)\/)([^?&/#]+)/i);
  if (urlMatch?.[1]) {
    try {
      return decodeURIComponent(urlMatch[1]).trim();
    } catch {
      return urlMatch[1].trim();
    }
  }
  return trimmed;
}

function getDisplayInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'G';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function resolveFlippedCameraIsFront(
  prevIsFront: boolean,
  prevFacing?: string | null,
  postFacing?: string | null
): boolean {
  const normalizedPrev = typeof prevFacing === 'string' ? prevFacing.toLowerCase() : undefined;
  const normalizedPost = typeof postFacing === 'string' ? postFacing.toLowerCase() : undefined;
  if (normalizedPost === 'environment' && normalizedPost !== normalizedPrev) return false;
  if (normalizedPost === 'user' && normalizedPost !== normalizedPrev) return true;
  return !prevIsFront;
}

export default function GuestJoinScreen() {
  const navigation = useNavigation<any>();
  const route = useRoute<any>();
  const insets = useSafeAreaInsets();

  const authUser = useAuthStore((s) => s.user);
  const initialDeepLinkRoomId =
    typeof route.params?.roomId === 'string' ? route.params.roomId.trim() : '';
  const [guestName, setGuestName] = useState(authUser?.name || '');
  const [guestEmail, setGuestEmail] = useState(authUser?.email || '');
  const [autoCreateAccount, setAutoCreateAccount] = useState(false);
  const [roomId, setRoomId] = useState(initialDeepLinkRoomId);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [micOn, setMicOn] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const [isFrontCamera, setIsFrontCamera] = useState(true);
  const [previewStream, setPreviewStream] = useState<any>(null);
  const [cameraPreviewKey, setCameraPreviewKey] = useState(0);
  const [cameraStarting, setCameraStarting] = useState(false);

  const previewStreamRef = useRef<any>(null);
  const micPreviewStreamRef = useRef<any>(null);

  const [nameFocused, setNameFocused] = useState(false);
  const [emailFocused, setEmailFocused] = useState(false);
  const [roomFocused, setRoomFocused] = useState(false);

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(20)).current;

  const stopVideoPreview = useCallback(() => {
    if (previewStreamRef.current) {
      try {
        previewStreamRef.current.getTracks?.().forEach((t: any) => t.stop());
      } catch {
        // Ignore track stop errors
      }
      previewStreamRef.current = null;
    }
    setPreviewStream(null);
  }, []);

  const stopMicPreview = useCallback(() => {
    if (micPreviewStreamRef.current) {
      try {
        micPreviewStreamRef.current.getTracks?.().forEach((t: any) => t.stop());
      } catch {
        // Ignore track stop errors
      }
      micPreviewStreamRef.current = null;
    }
  }, []);

  const stopAllPreviewMedia = useCallback(() => {
    stopVideoPreview();
    stopMicPreview();
  }, [stopVideoPreview, stopMicPreview]);

  useEffect(() => {
    return () => {
      stopAllPreviewMedia();
    };
  }, [stopAllPreviewMedia]);

  const handleToggleCamera = async () => {
    setError('');
    if (cameraOn) {
      stopVideoPreview();
      setCameraOn(false);
      return;
    }

    if (Platform.OS === 'android') {
      try {
        const granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.CAMERA,
        );
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          setError('Camera permission is required to preview your video.');
          return;
        }
      } catch {
        setError('Unable to request camera permission.');
        return;
      }
    }

    if (!mediaDevices?.getUserMedia) {
      setCameraOn(true);
      return;
    }

    setCameraStarting(true);
    try {
      const stream = await mediaDevices.getUserMedia({
        video: {
          facingMode: isFrontCamera ? 'user' : 'environment',
          width: { ideal: 640 },
          height: { ideal: 480 },
          frameRate: { ideal: 24 },
        },
        audio: false,
      });
      stopVideoPreview();
      previewStreamRef.current = stream;
      setPreviewStream(stream);
      setCameraPreviewKey((k) => k + 1);
      setCameraOn(true);
    } catch (err: any) {
      stopVideoPreview();
      setCameraOn(false);
      setError(err?.message || 'Unable to start camera preview.');
    } finally {
      setCameraStarting(false);
    }
  };

  const handleFlipCamera = () => {
    const track = previewStreamRef.current?.getVideoTracks?.()?.[0];
    if (track && track.readyState !== 'ended' && typeof track._switchCamera === 'function') {
      const prevFacing = track.getSettings?.()?.facingMode;
      track._switchCamera();
      const postFacing = track.getSettings?.()?.facingMode;
      setIsFrontCamera((prev) => resolveFlippedCameraIsFront(prev, prevFacing, postFacing));
    }
  };

  const handleToggleMic = async () => {
    setError('');
    if (micOn) {
      stopMicPreview();
      setMicOn(false);
      return;
    }

    if (Platform.OS === 'android') {
      try {
        const granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
        );
        if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
          setError('Microphone permission is required to enable your mic.');
          return;
        }
      } catch {
        setError('Unable to request microphone permission.');
        return;
      }
    }

    if (mediaDevices?.getUserMedia) {
      try {
        const audioStream = await mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        stopMicPreview();
        micPreviewStreamRef.current = audioStream;
      } catch (err: any) {
        stopMicPreview();
        setMicOn(false);
        setError(err?.message || 'Unable to access microphone.');
        return;
      }
    }

    setMicOn(true);
  };

  useEffect(() => {
    if (typeof route.params?.roomId === 'string' && route.params.roomId.trim()) {
      setRoomId(route.params.roomId.trim());
    }
  }, [route.params?.roomId]);

  useEffect(() => {
    if (authUser?.name && !guestName) {
      setGuestName(authUser.name);
    }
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
  }, [authUser]);

  const handlePasteRoomId = async () => {
    try {
      const clip = await Clipboard.getStringAsync();
      if (clip && clip.trim()) {
        setRoomId(extractRoomIdFromInput(clip));
        setError('');
      }
    } catch {
      // Ignore clipboard access errors
    }
  };

  const handleBack = () => {
    if (navigation.canGoBack()) {
      navigation.goBack();
    } else {
      navigation.navigate('Welcome');
    }
  };

  const handleJoin = async () => {
    setError('');
    const name = guestName.trim() || authUser?.name || '';
    const room = extractRoomIdFromInput(roomId);

    if (!name) {
      setError('Please enter your display name.');
      return;
    }
    if (!room) {
      setError('Please enter the Room ID.');
      return;
    }
    const trimmedEmail = guestEmail.trim();
    if (!authUser && autoCreateAccount && (!trimmedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail))) {
      setError('Please enter a valid email address to create an account.');
      return;
    }

    setLoading(true);
    try {
      // 1. Validate the room exists
      const validation = await validateMeetingKv4(room);
      if (!validation?.success) {
        setError('Room not found. Please check the Room ID and try again.');
        setLoading(false);
        return;
      }

      // 2. Obtain a WebSocket meeting token via the guest pre-join flow
      const userEmail = authUser?.email || trimmedEmail || `guest-${Date.now()}@konn3ct.guest`;
      const explicitOptIn = !authUser && Boolean(autoCreateAccount);
      const tokenRes = await getAttendeeToken(
        room,
        name,
        userEmail,
        cameraOn,
        micOn,
        explicitOptIn,
      );

      const meetingToken = typeof tokenRes === 'string' ? tokenRes : tokenRes.token;
      const deepLinkSignalUrl =
        typeof route.params?.signalUrl === 'string'
          ? route.params.signalUrl
          : undefined;
      const signalUrl =
        (typeof tokenRes === 'string' ? undefined : tokenRes.signalUrl) ||
        deepLinkSignalUrl;
      const canonicalRoom =
        (typeof tokenRes !== 'string' && tokenRes.roomId) ||
        validation?.room?.url ||
        validation?.room?.slug ||
        validation?.data?.url ||
        validation?.data?.slug ||
        room;
      const resolvedRoomName =
        validation?.data?.name ||
        validation?.room?.name ||
        undefined;

      // 3. Release preview camera/mic tracks cleanly before handoff to Lobby -> Meeting
      stopAllPreviewMedia();

      // 4. Navigate to the lobby, which handles waiting-room admission
      //    before forwarding to the meeting screen.
      navigation.navigate('GuestLobby', {
        roomId: canonicalRoom,
        ...(resolvedRoomName ? { roomName: resolvedRoomName } : {}),
        meetingToken,
        signalUrl,
        micOn,
        cameraOn,
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to join. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const displayName = guestName.trim() || 'Guest';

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
          testID="guest-back-button"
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
        keyboardDismissMode="none"
        showsVerticalScrollIndicator={false}
        enableOnAndroid
        scrollEnabled
        extraScrollHeight={Platform.OS === 'ios' ? 60 : 80}
      >
        <Animated.View
          style={[
            styles.contentWrapper,
            { opacity: fadeAnim, transform: [{ translateY: slideAnim }] },
          ]}
        >
          {/* Heading */}
          <View style={styles.headingBlock}>
            <Text style={styles.pageTitle}>Join a Meeting</Text>
            <Text style={styles.pageSubtitle}>
              Set your display name and audio/video preferences before entering.
            </Text>
          </View>

          {/* Sleek Dark Pre-Join Preview Card with Dedicated Live Camera Viewport + Non-Overlapping Controls */}
          <View style={styles.previewCard} testID="guest-preview-card">
            <View style={styles.previewViewport}>
              {cameraOn && previewStream ? (
                <RTCView
                  key={`guest-preview-cam-${cameraPreviewKey}`}
                  streamURL={
                    typeof previewStream.toURL === 'function'
                      ? previewStream.toURL()
                      : ''
                  }
                  style={styles.previewRtcView}
                  objectFit="cover"
                  mirror={isFrontCamera}
                  zOrder={1}
                  testID="guest-camera-rtcview"
                />
              ) : (
                <View style={styles.previewCenter}>
                  <View style={styles.avatarRing}>
                    <View style={styles.avatarCircle}>
                      {cameraStarting ? (
                        <ActivityIndicator color={AUTH_COLORS.white} size="small" />
                      ) : (
                        <Text style={styles.avatarInitials}>
                          {getDisplayInitials(guestName)}
                        </Text>
                      )}
                    </View>
                  </View>
                  <Text style={styles.previewName} numberOfLines={1}>
                    {displayName}
                  </Text>
                  <Text style={styles.previewStatus}>
                    {micOn ? 'Mic on' : 'Mic muted'} •{' '}
                    {cameraStarting
                      ? 'Starting camera...'
                      : cameraOn
                        ? 'Camera on'
                        : 'Camera off'}
                  </Text>
                </View>
              )}
            </View>

            <View style={styles.previewFooter}>
              {cameraOn && previewStream ? (
                <View style={styles.previewStatusBar}>
                  <View
                    style={[
                      styles.liveDot,
                      { backgroundColor: micOn ? '#34D399' : '#94A3B8' },
                    ]}
                  />
                  <Text style={styles.liveNamePillText} numberOfLines={1}>
                    {displayName}
                  </Text>
                  <Text style={styles.previewStatusInline}>
                    • {micOn ? 'Mic on' : 'Mic muted'}
                  </Text>
                </View>
              ) : null}

              <View style={styles.previewControlsRow}>
                <TouchableOpacity
                  style={[
                    styles.mediaPillBtn,
                    micOn ? styles.mediaPillBtnOn : styles.mediaPillBtnOff,
                  ]}
                  onPress={handleToggleMic}
                  activeOpacity={0.82}
                  testID="guest-mic-toggle"
                >
                  {micOn ? (
                    <Mic size={18} color={AUTH_COLORS.white} strokeWidth={2.2} />
                  ) : (
                    <MicOff size={18} color="#CBD5E1" strokeWidth={2.2} />
                  )}
                  <Text
                    style={[
                      styles.mediaPillText,
                      micOn && styles.mediaPillTextOn,
                    ]}
                  >
                    {micOn ? 'Mic On' : 'Mic Off'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[
                    styles.mediaPillBtn,
                    cameraOn ? styles.mediaPillBtnOn : styles.mediaPillBtnOff,
                  ]}
                  onPress={handleToggleCamera}
                  disabled={cameraStarting}
                  activeOpacity={0.82}
                  testID="guest-camera-toggle"
                >
                  {cameraOn ? (
                    <Video size={18} color={AUTH_COLORS.white} strokeWidth={2.2} />
                  ) : (
                    <VideoOff size={18} color="#CBD5E1" strokeWidth={2.2} />
                  )}
                  <Text
                    style={[
                      styles.mediaPillText,
                      cameraOn && styles.mediaPillTextOn,
                    ]}
                  >
                    {cameraStarting
                      ? 'Starting...'
                      : cameraOn
                        ? 'Camera On'
                        : 'Camera Off'}
                  </Text>
                </TouchableOpacity>

                {cameraOn && previewStream ? (
                  <TouchableOpacity
                    style={[styles.mediaPillBtn, styles.mediaPillBtnCompact, styles.mediaPillBtnOn]}
                    onPress={handleFlipCamera}
                    activeOpacity={0.82}
                    testID="guest-camera-flip"
                  >
                    <SwitchCamera size={18} color={AUTH_COLORS.white} strokeWidth={2.2} />
                    <Text style={[styles.mediaPillText, styles.mediaPillTextOn]}>
                      Flip
                    </Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          </View>

          {/* Clean Form Container */}
          <View style={styles.formCard}>
            {error ? (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{error}</Text>
              </View>
            ) : null}

            {/* Display Name */}
            <View style={styles.fieldContainer}>
              <Text style={styles.label}>Your Name</Text>
              <View
                style={[
                  styles.inputWrapper,
                  nameFocused && styles.inputWrapperFocused,
                ]}
              >
                <User
                  color={nameFocused ? AUTH_COLORS.brandGreen : AUTH_COLORS.textMuted}
                  size={18}
                  style={styles.inputIcon}
                />
                <TextInput
                  style={styles.input}
                  placeholder="e.g. John Doe"
                  placeholderTextColor={AUTH_COLORS.textMuted}
                  value={guestName}
                  onChangeText={setGuestName}
                  onFocus={() => setNameFocused(true)}
                  onBlur={() => setNameFocused(false)}
                  returnKeyType="next"
                  autoCorrect={false}
                  testID="guest-name-input"
                />
              </View>
            </View>

            {/* Room ID with one-tap Paste */}
            <View style={styles.fieldContainer}>
              <Text style={styles.label}>Room ID or Invite Link</Text>
              <View
                style={[
                  styles.inputWrapper,
                  roomFocused && styles.inputWrapperFocused,
                ]}
              >
                <Hash
                  color={roomFocused ? AUTH_COLORS.brandGreen : AUTH_COLORS.textMuted}
                  size={18}
                  style={styles.inputIcon}
                />
                <TextInput
                  style={styles.input}
                  placeholder="e.g. OdeS032a9"
                  placeholderTextColor={AUTH_COLORS.textMuted}
                  value={roomId}
                  onChangeText={setRoomId}
                  onFocus={() => setRoomFocused(true)}
                  onBlur={() => setRoomFocused(false)}
                  returnKeyType="go"
                  onSubmitEditing={handleJoin}
                  autoCapitalize="none"
                  autoCorrect={false}
                  testID="room-id-input"
                />
                <TouchableOpacity
                  style={styles.pasteChip}
                  onPress={handlePasteRoomId}
                  activeOpacity={0.75}
                  testID="guest-paste-room-btn"
                >
                  <ClipboardPaste size={13} color={AUTH_COLORS.brandGreen} strokeWidth={2.2} />
                  <Text style={styles.pasteChipText}>Paste</Text>
                </TouchableOpacity>
              </View>
            </View>

            {/* Optional Email + Explicit Account Creation Consent (KV1-PLS-124, unchecked by default) */}
            {!authUser ? (
              <>
                <View style={styles.fieldContainer}>
                  <Text style={styles.label}>Your Email (Optional)</Text>
                  <View
                    style={[
                      styles.inputWrapper,
                      emailFocused && styles.inputWrapperFocused,
                    ]}
                  >
                    <Mail
                      color={emailFocused ? AUTH_COLORS.brandGreen : AUTH_COLORS.textMuted}
                      size={18}
                      style={styles.inputIcon}
                    />
                    <TextInput
                      style={styles.input}
                      placeholder="e.g. john@example.com"
                      placeholderTextColor={AUTH_COLORS.textMuted}
                      value={guestEmail}
                      onChangeText={setGuestEmail}
                      onFocus={() => setEmailFocused(true)}
                      onBlur={() => setEmailFocused(false)}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      autoCorrect={false}
                      testID="guest-email-input"
                    />
                  </View>
                </View>

                <TouchableOpacity
                  style={styles.consentRow}
                  onPress={() => setAutoCreateAccount((prev) => !prev)}
                  activeOpacity={0.8}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: autoCreateAccount }}
                  testID="guest-auto-create-account-checkbox"
                >
                  <View
                    style={[
                      styles.consentBox,
                      autoCreateAccount && styles.consentBoxChecked,
                    ]}
                  >
                    {autoCreateAccount ? (
                      <Check size={13} color={AUTH_COLORS.white} strokeWidth={3} />
                    ) : null}
                  </View>
                  <Text style={styles.consentText}>
                    Create a Konn3ct account for me automatically using my name and email.
                  </Text>
                </TouchableOpacity>
              </>
            ) : null}

            {/* Join Meeting Primary CTA */}
            <TouchableOpacity
              style={[styles.primaryButton, loading && styles.primaryButtonDisabled]}
              onPress={handleJoin}
              disabled={loading}
              activeOpacity={0.86}
              testID="guest-join-button"
            >
              {loading ? (
                <ActivityIndicator color={AUTH_COLORS.white} style={styles.spinner} />
              ) : null}
              <Text style={styles.primaryButtonText}>
                {loading ? 'Joining...' : 'Join Meeting'}
              </Text>
            </TouchableOpacity>
          </View>

          {/* Footer link */}
          <View style={styles.footerRow}>
            <Text style={styles.footerText}>Have an account? </Text>
            <TouchableOpacity
              hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
              onPress={() => navigation.navigate('Login')}
            >
              <Text style={styles.footerLink}>Sign In</Text>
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
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 32,
  },
  contentWrapper: {
    flex: 1,
    width: '100%',
    maxWidth: 480,
    alignSelf: 'center',
  },
  headingBlock: {
    marginBottom: 18,
    paddingHorizontal: 2,
  },
  pageTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: AUTH_COLORS.textPrimary,
    letterSpacing: -0.5,
    marginBottom: 4,
  },
  pageSubtitle: {
    fontSize: 13.5,
    color: AUTH_COLORS.textSecondary,
    lineHeight: 20,
  },

  // Dark Pre-Join Preview Card (split viewport + non-overlapping controls for Android SurfaceView)
  previewCard: {
    backgroundColor: AUTH_COLORS.darkStage,
    borderRadius: 22,
    marginBottom: 18,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(148, 163, 184, 0.16)',
  },
  previewViewport: {
    width: '100%',
    height: 196,
    backgroundColor: AUTH_COLORS.darkStage,
    justifyContent: 'center',
    alignItems: 'center',
  },
  previewRtcView: {
    width: '100%',
    height: '100%',
  },
  previewFooter: {
    backgroundColor: AUTH_COLORS.darkStage,
    paddingHorizontal: 14,
    paddingTop: 10,
    paddingBottom: 14,
  },
  previewStatusBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 10,
    paddingHorizontal: 2,
  },
  liveDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  liveNamePillText: {
    color: AUTH_COLORS.white,
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
  },
  previewStatusInline: {
    color: '#94A3B8',
    fontSize: 12,
    fontWeight: '500',
  },
  previewCenter: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarRing: {
    width: 72,
    height: 72,
    borderRadius: 36,
    borderWidth: 2,
    borderColor: 'rgba(52, 211, 153, 0.45)',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },
  avatarCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: AUTH_COLORS.brandGreen,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInitials: {
    fontSize: 22,
    fontWeight: '800',
    color: AUTH_COLORS.white,
    letterSpacing: 0.5,
  },
  previewName: {
    fontSize: 16,
    fontWeight: '700',
    color: AUTH_COLORS.white,
    marginBottom: 3,
    maxWidth: 240,
  },
  previewStatus: {
    fontSize: 12,
    color: '#94A3B8',
    fontWeight: '500',
  },
  previewControlsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  mediaPillBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 11,
    borderRadius: 14,
    borderWidth: 1,
  },
  mediaPillBtnCompact: {
    flex: 0,
    paddingHorizontal: 14,
  },
  mediaPillBtnOn: {
    backgroundColor: AUTH_COLORS.brandGreen,
    borderColor: 'rgba(167, 243, 208, 0.35)',
  },
  mediaPillBtnOff: {
    backgroundColor: AUTH_COLORS.darkStageSurface,
    borderColor: 'rgba(148, 163, 184, 0.22)',
  },
  mediaPillText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#CBD5E1',
  },
  mediaPillTextOn: {
    color: AUTH_COLORS.white,
  },

  // Clean Form Card
  formCard: {
    backgroundColor: AUTH_COLORS.surface,
    borderRadius: 22,
    padding: 20,
    borderWidth: 1,
    borderColor: AUTH_COLORS.border,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.04,
    shadowRadius: 12,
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

  fieldContainer: {
    marginBottom: 16,
  },
  label: {
    color: AUTH_COLORS.textPrimary,
    fontWeight: '600',
    fontSize: 13,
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
  pasteChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: AUTH_COLORS.brandGreenSoft,
    borderWidth: 1,
    borderColor: AUTH_COLORS.brandGreenBorder,
    borderRadius: 8,
    paddingHorizontal: 9,
    paddingVertical: 5,
    marginLeft: 8,
  },
  pasteChipText: {
    fontSize: 12,
    fontWeight: '700',
    color: AUTH_COLORS.brandGreen,
  },

  consentRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: AUTH_COLORS.brandGreenSoft,
    borderWidth: 1,
    borderColor: AUTH_COLORS.brandGreenBorder,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 14,
  },
  consentBox: {
    width: 20,
    height: 20,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: AUTH_COLORS.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 1,
  },
  consentBoxChecked: {
    backgroundColor: AUTH_COLORS.brandGreen,
    borderColor: AUTH_COLORS.brandGreen,
  },
  consentText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 18,
    color: AUTH_COLORS.textSecondary,
  },

  primaryButton: {
    backgroundColor: AUTH_COLORS.brandGreen,
    borderRadius: 14,
    height: 54,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 6,
    shadowColor: AUTH_COLORS.brandGreen,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.24,
    shadowRadius: 12,
    elevation: 4,
  },
  primaryButtonDisabled: {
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
    marginTop: 20,
    paddingVertical: 8,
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
