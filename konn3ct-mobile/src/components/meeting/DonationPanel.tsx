import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Modal,
  Alert,
  ActivityIndicator,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  StatusBar,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { X, Gift, Power, CheckCircle2 } from 'lucide-react-native';
import { useMeetingStore } from '../../store/useMeetingStore';
import { useAuthStore } from '../../store/useAuthStore';
import { MediasoupService, SIGNAL_SERVER_DOMAIN } from '../../webrtc/MediasoupService';
import { meetingThemeTokens } from '../../theme/meetingTheme';
import { APP_CONFIG } from '../../config/appConfig';

interface DonationPanelProps {
  service?: MediasoupService | null;
  roomId?: string;
}

const ENV_PAYSTACK_PUBLIC_KEY =
  process.env.EXPO_PUBLIC_PAYSTACK_PUBLIC_KEY?.trim() ||
  process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?.trim() ||
  '';

const PRESET_AMOUNTS: Record<'NGN' | 'USD', number[]> = {
  NGN: [1000, 5000, 10000, 50000],
  USD: [5, 10, 25, 100],
};

export function DonationPanel({ service = null, roomId }: DonationPanelProps) {
  const setActivePane = useMeetingStore((s) => s.setActivePane);
  const isDonationActive = useMeetingStore((s) => s.isDonationActive);
  const totalDonations = useMeetingStore((s) => s.totalDonations);
  const isHost = useMeetingStore((s) => s.isHost);
  const currentUserRole = useMeetingStore((s) => s.currentUserRole);
  const currentUserId = useMeetingStore((s) => s.currentUserId);
  const theme = useMeetingStore((s) => s.theme);
  const tokens = meetingThemeTokens[theme];
  const { user } = useAuthStore();

  const canManageDonation =
    isHost ||
    currentUserRole === 'host' ||
    currentUserRole === 'co-host' ||
    service?.userRole === 'host' ||
    service?.userRole === 'co-host';

  const insets = useSafeAreaInsets();
  const [currency, setCurrency] = useState<'NGN' | 'USD'>('NGN');
  const [amount, setAmount] = useState<string>('');
  const [isCheckoutOpen, setIsCheckoutOpen] = useState<boolean>(false);
  const [checkoutReference, setCheckoutReference] = useState<string>('');
  const [isVerifying, setIsVerifying] = useState<boolean>(false);
  const [isLoadingConfig, setIsLoadingConfig] = useState<boolean>(false);
  const [paystackPublicKey, setPaystackPublicKey] = useState<string>(ENV_PAYSTACK_PUBLIC_KEY);

  const fetchPaystackPublicKey = useCallback(async (): Promise<string> => {
    const backendDomain = SIGNAL_SERVER_DOMAIN || 'localhost:3000';
    const protocol = backendDomain.includes('localhost') ? 'http' : 'https';
    try {
      const res = await fetch(`${protocol}://${backendDomain}/api/payments/config`);
      if (res.ok) {
        const data = await res.json();
        const serverKey = typeof data?.publicKey === 'string' ? data.publicKey.trim() : '';
        if (serverKey) {
          setPaystackPublicKey(serverKey);
          return serverKey;
        }
      }
    } catch (err) {
      console.warn('[DonationPanel] Failed to fetch /api/payments/config:', err);
    }
    return paystackPublicKey || ENV_PAYSTACK_PUBLIC_KEY;
  }, [paystackPublicKey]);

  useEffect(() => {
    if (APP_CONFIG.SHOW_DONATIONS) {
      void fetchPaystackPublicKey();
    }
  }, [fetchPaystackPublicKey]);

  const parsedAmount = useMemo(() => {
    const clean = amount.replace(/[^0-9]/g, '');
    const num = parseInt(clean, 10);
    return Number.isFinite(num) && num > 0 ? num : 0;
  }, [amount]);

  const resolvedRoomId = roomId || (service as any)?.roomId || 'meeting';
  const donorId = currentUserId || service?.currentUserId || String(user?.id || 'guest');
  const donorEmail = user?.email || `participant_${donorId}@konn3ct.net`;
  const currencySymbol = currency === 'NGN' ? '₦' : '$';

  const handleToggleDonationStatus = () => {
    if (!canManageDonation) return;
    const nextState = !isDonationActive;
    if (service) {
      service.sendDonationStatus(nextState);
    } else {
      useMeetingStore.getState().setIsDonationActive(nextState);
    }
  };

  const verifyAndBroadcastDonation = async (reference: string) => {
    if (parsedAmount <= 0) return;
    setIsVerifying(true);
    try {
      // 1. Notify all participants via WebSocket (matches Web DonationModal.tsx)
      if (service) {
        service.sendDonationSuccess(parsedAmount, currency);
      } else {
        useMeetingStore.getState().addDonationAmount(parsedAmount);
      }

      // 2. Verify and record transaction in backend DB (/api/payments/donate/verify)
      const backendDomain = SIGNAL_SERVER_DOMAIN || 'localhost:3000';
      const protocol = backendDomain.includes('localhost') ? 'http' : 'https';
      await fetch(`${protocol}://${backendDomain}/api/payments/donate/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          reference,
          amountKobo: parsedAmount * 100,
          currency,
          roomId: resolvedRoomId,
        }),
      }).catch((err) => {
        console.warn('[DonationPanel] Failed to record donation on backend:', err);
      });

      setIsCheckoutOpen(false);
      setAmount('');
      Alert.alert(
        'Thank You! 🎁',
        'Thank you for your generous donation!',
        [{ text: 'Done', onPress: () => setActivePane('none') }]
      );
    } finally {
      setIsVerifying(false);
    }
  };

  const handleStartCheckout = async () => {
    if (parsedAmount <= 0 || isLoadingConfig) return;
    setIsLoadingConfig(true);
    try {
      const resolvedKey = await fetchPaystackPublicKey();
      if (!resolvedKey) {
        Alert.alert(
          'Payment Unavailable',
          'Paystack payment configuration is currently unavailable. Please try again shortly.'
        );
        return;
      }
      const ref = `donate_${Date.now()}_${donorId}`;
      setCheckoutReference(ref);
      setIsCheckoutOpen(true);
    } finally {
      setIsLoadingConfig(false);
    }
  };

  const paystackHtml = useMemo(() => {
    if (!isCheckoutOpen || parsedAmount <= 0 || !checkoutReference || !paystackPublicKey) return '';
    const amountKobo = parsedAmount * 100;
    const safeEmail = JSON.stringify(donorEmail);
    const safeCurrency = JSON.stringify(currency);
    const safeRef = JSON.stringify(checkoutReference);
    const safeKey = JSON.stringify(paystackPublicKey);

    return `<!DOCTYPE html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
    <style>
      body {
        margin: 0;
        padding: 0;
        background-color: #0f172a;
        color: #f8fafc;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        display: flex;
        align-items: center;
        justify-content: center;
        height: 100vh;
      }
      .loader {
        text-align: center;
        font-size: 14px;
        color: #94a3b8;
      }
    </style>
  </head>
  <body>
    <div class="loader">Opening secure Paystack checkout...</div>
    <script src="https://js.paystack.co/v1/inline.js"></script>
    <script>
      function startPaystack() {
        if (!window.PaystackPop) {
          setTimeout(startPaystack, 150);
          return;
        }
        try {
          var handler = PaystackPop.setup({
            key: ${safeKey},
            email: ${safeEmail},
            amount: ${amountKobo},
            currency: ${safeCurrency},
            ref: ${safeRef},
            callback: function(response) {
              window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
                event: 'success',
                reference: (response && response.reference) ? response.reference : ${safeRef}
              }));
            },
            onClose: function() {
              window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
                event: 'closed'
              }));
            }
          });
          handler.openIframe();
        } catch (err) {
          window.ReactNativeWebView && window.ReactNativeWebView.postMessage(JSON.stringify({
            event: 'error',
            message: err && err.message ? err.message : 'Unable to initialize Paystack'
          }));
        }
      }
      window.onload = startPaystack;
    </script>
  </body>
</html>`;
  }, [isCheckoutOpen, parsedAmount, checkoutReference, donorEmail, currency, paystackPublicKey]);

  if (!APP_CONFIG.SHOW_DONATIONS) return null;

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[
        styles.container,
        {
          backgroundColor: tokens.bgSurface || tokens.bgElevated,
          borderColor: tokens.borderStrong || tokens.border,
        },
      ]}
      testID="donation-panel"
    >
      {/* Header */}
      <View
        style={[
          styles.header,
          {
            borderBottomColor: tokens.border,
            backgroundColor: tokens.bgElevated,
          },
        ]}
      >
        <View style={styles.headerTitleRow}>
          <View style={[styles.headerIconBadge, { backgroundColor: tokens.primarySoft }]}>
            <Gift size={18} color={tokens.primary} />
          </View>
          <Text style={[styles.title, { color: tokens.textPrimary }]}>Support & Offering</Text>
        </View>
        <TouchableOpacity
          onPress={() => setActivePane('none')}
          style={styles.closeBtn}
          testID="close-donation-panel-btn"
        >
          <X size={20} color={tokens.textMuted} />
        </TouchableOpacity>
      </View>

      <ScrollView
        style={[styles.scrollArea, { backgroundColor: tokens.bgSurface || tokens.bgElevated }]}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {/* Host / Co-Host Controls Card */}
        {canManageDonation && (
          <View
            style={[
              styles.hostCard,
              {
                backgroundColor: tokens.bgElevated,
                borderColor: tokens.border,
              },
            ]}
            testID="donation-host-controls"
          >
            <View style={styles.hostCardTop}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.hostCardLabel, { color: tokens.textPrimary }]}>
                  Host Donation Controls
                </Text>
                <Text style={[styles.hostCardSub, { color: tokens.textMuted }]}>
                  {isDonationActive
                    ? 'Participants can currently send donations'
                    : 'Enable donations so participants can contribute'}
                </Text>
              </View>
              <TouchableOpacity
                style={[
                  styles.hostToggleBtn,
                  {
                    backgroundColor: isDonationActive ? tokens.danger : tokens.primary,
                  },
                ]}
                onPress={handleToggleDonationStatus}
                testID="host-toggle-donation-btn"
              >
                <Power size={14} color="#ffffff" />
                <Text style={styles.hostToggleBtnText}>
                  {isDonationActive ? 'Stop Donation' : 'Start Donation'}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={[styles.totalRaisedRow, { borderTopColor: tokens.border }]}>
              <Text style={[styles.totalRaisedLabel, { color: tokens.textSecondary }]}>
                Total Raised in Session
              </Text>
              <Text
                style={[styles.totalRaisedValue, { color: tokens.primary }]}
                testID="total-donations-amount"
              >
                {currencySymbol}
                {Number(totalDonations || 0).toLocaleString(undefined, {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </Text>
            </View>
          </View>
        )}

        {/* Participant Inactive State */}
        {!isDonationActive ? (
          <View style={styles.inactiveState} testID="donation-inactive-state">
            <View style={[styles.heroIconCircle, { backgroundColor: tokens.primarySoft }]}>
              <Gift size={28} color={tokens.primary} />
            </View>
            <Text style={[styles.heroTitle, { color: tokens.textPrimary }]}>
              Donations Not Active
            </Text>
            <Text style={[styles.heroSubtitle, { color: tokens.textMuted }]}>
              {canManageDonation
                ? 'Tap "Start Donation" above to open Support & Offering for everyone in this meeting.'
                : 'The host has not enabled Support & Offering for this meeting yet.'}
            </Text>
          </View>
        ) : (
          /* Active Donation Form (matches Web DonationModal.tsx) */
          <View testID="donation-active-form">
            <View style={styles.heroHeader}>
              <View style={[styles.heroIconCircle, { backgroundColor: tokens.primarySoft }]}>
                <Gift size={24} color={tokens.primary} />
              </View>
              <Text style={[styles.heroTitle, { color: tokens.textPrimary }]}>
                Support & Offering
              </Text>
              <Text style={[styles.heroSubtitle, { color: tokens.textMuted }]}>
                Your generous donation supports the host.
              </Text>
            </View>

            {/* Currency Selector */}
            <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>Currency</Text>
            <View style={styles.currencyRow}>
              <TouchableOpacity
                style={[
                  styles.currencyOption,
                  {
                    backgroundColor:
                      currency === 'NGN' ? tokens.primarySoft : tokens.bgElevated,
                    borderColor: currency === 'NGN' ? tokens.primary : tokens.border,
                  },
                ]}
                onPress={() => setCurrency('NGN')}
                testID="currency-ngn-btn"
              >
                <Text
                  style={[
                    styles.currencyOptionText,
                    {
                      color: currency === 'NGN' ? tokens.primary : tokens.textPrimary,
                      fontWeight: currency === 'NGN' ? '700' : '500',
                    },
                  ]}
                >
                  🇳🇬 NGN (Naira)
                </Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={[
                  styles.currencyOption,
                  {
                    backgroundColor:
                      currency === 'USD' ? tokens.primarySoft : tokens.bgElevated,
                    borderColor: currency === 'USD' ? tokens.primary : tokens.border,
                  },
                ]}
                onPress={() => setCurrency('USD')}
                testID="currency-usd-btn"
              >
                <Text
                  style={[
                    styles.currencyOptionText,
                    {
                      color: currency === 'USD' ? tokens.primary : tokens.textPrimary,
                      fontWeight: currency === 'USD' ? '700' : '500',
                    },
                  ]}
                >
                  🇺🇸 USD (Dollars)
                </Text>
              </TouchableOpacity>
            </View>

            {/* Quick Preset Amounts */}
            <View style={styles.presetsRow}>
              {PRESET_AMOUNTS[currency].map((preset) => {
                const isSelected = parsedAmount === preset;
                return (
                  <TouchableOpacity
                    key={preset}
                    style={[
                      styles.presetChip,
                      {
                        backgroundColor: isSelected
                          ? tokens.primary
                          : tokens.bgElevated,
                        borderColor: isSelected ? tokens.primary : tokens.border,
                      },
                    ]}
                    onPress={() => setAmount(String(preset))}
                    testID={`preset-amount-${preset}`}
                  >
                    <Text
                      style={[
                        styles.presetChipText,
                        { color: isSelected ? '#ffffff' : tokens.textPrimary },
                      ]}
                    >
                      {currencySymbol}
                      {preset.toLocaleString()}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* Custom Amount Input */}
            <Text style={[styles.fieldLabel, { color: tokens.textSecondary }]}>Amount</Text>
            <View
              style={[
                styles.amountInputWrapper,
                {
                  backgroundColor: tokens.bgElevated,
                  borderColor: parsedAmount > 0 ? tokens.primary : tokens.border,
                },
              ]}
            >
              <Text style={[styles.currencyPrefix, { color: tokens.textMuted }]}>
                {currencySymbol}
              </Text>
              <TextInput
                style={[styles.amountInput, { color: tokens.textPrimary }]}
                placeholder="0.00"
                placeholderTextColor={tokens.textMuted}
                keyboardType="numeric"
                value={amount}
                onChangeText={(val) => setAmount(val.replace(/[^0-9]/g, ''))}
                testID="donation-amount-input"
              />
            </View>

            {/* Donate Action Button */}
            <TouchableOpacity
              style={[
                styles.donateBtn,
                {
                  backgroundColor:
                    parsedAmount > 0 ? tokens.primary : tokens.bgElevated,
                  opacity: parsedAmount > 0 && !isVerifying && !isLoadingConfig ? 1 : 0.6,
                },
              ]}
              disabled={parsedAmount <= 0 || isVerifying || isLoadingConfig}
              onPress={handleStartCheckout}
              testID="donate-submit-btn"
            >
              {isVerifying || isLoadingConfig ? (
                <ActivityIndicator size="small" color="#ffffff" />
              ) : (
                <Text
                  style={[
                    styles.donateBtnText,
                    {
                      color: parsedAmount > 0 ? '#ffffff' : tokens.textMuted,
                    },
                  ]}
                >
                  {parsedAmount > 0
                    ? `Donate ${currency} ${parsedAmount.toLocaleString()}`
                    : 'Enter an amount'}
                </Text>
              )}
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>

      {/* Paystack Inline Checkout Modal */}
      <Modal
        visible={isCheckoutOpen}
        animationType="slide"
        transparent={false}
        onRequestClose={() => setIsCheckoutOpen(false)}
      >
        <View style={styles.checkoutModalContainer}>
          <View
            style={[
              styles.checkoutHeader,
              {
                paddingTop:
                  Math.max(
                    insets.top,
                    Platform.OS === 'android' ? (StatusBar.currentHeight ?? 24) : 44
                  ) + 10,
              },
            ]}
          >
            <Text style={styles.checkoutHeaderTitle}>
              Paystack Checkout ({currency} {parsedAmount.toLocaleString()})
            </Text>
            <TouchableOpacity
              onPress={() => setIsCheckoutOpen(false)}
              style={styles.closeBtn}
              testID="close-paystack-checkout-btn"
            >
              <X size={20} color="#94a3b8" />
            </TouchableOpacity>
          </View>

          {paystackHtml ? (
            <WebView
              source={{ html: paystackHtml, baseUrl: 'https://checkout.paystack.com' }}
              style={{ flex: 1, backgroundColor: '#0f172a' }}
              javaScriptEnabled={true}
              domStorageEnabled={true}
              startInLoadingState={true}
              testID="paystack-checkout-webview"
              onMessage={(event) => {
                try {
                  const data = JSON.parse(event.nativeEvent.data);
                  if (data.event === 'success') {
                    void verifyAndBroadcastDonation(data.reference || checkoutReference);
                  } else if (data.event === 'closed') {
                    setIsCheckoutOpen(false);
                  } else if (data.event === 'error') {
                    setIsCheckoutOpen(false);
                    Alert.alert('Payment Error', data.message || 'Could not load Paystack.');
                  }
                } catch (_) {}
              }}
            />
          ) : null}
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    bottom: 80,
    left: 16,
    right: 16,
    maxHeight: 520,
    borderRadius: 20,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.3,
    shadowRadius: 12,
    elevation: 12,
    zIndex: 100,
  },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerIconBadge: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 16,
    fontWeight: '700',
  },
  closeBtn: {
    padding: 4,
  },
  scrollArea: {
    flexGrow: 0,
  },
  scrollContent: {
    padding: 16,
    gap: 14,
  },
  hostCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 12,
    gap: 10,
  },
  hostCardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  hostCardLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  hostCardSub: {
    fontSize: 11,
    marginTop: 2,
  },
  hostToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
  },
  hostToggleBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  totalRaisedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 10,
    borderTopWidth: 1,
  },
  totalRaisedLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  totalRaisedValue: {
    fontSize: 16,
    fontWeight: '800',
  },
  inactiveState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 28,
    paddingHorizontal: 16,
  },
  heroHeader: {
    alignItems: 'center',
    marginBottom: 14,
  },
  heroIconCircle: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 10,
  },
  heroTitle: {
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  heroSubtitle: {
    fontSize: 13,
    textAlign: 'center',
    marginTop: 4,
    lineHeight: 18,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
    marginTop: 4,
  },
  currencyRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 10,
  },
  currencyOption: {
    flex: 1,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
  },
  currencyOptionText: {
    fontSize: 13,
  },
  presetsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 10,
  },
  presetChip: {
    flex: 1,
    minWidth: '22%',
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
  },
  presetChipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  amountInputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    height: 48,
    marginBottom: 14,
  },
  currencyPrefix: {
    fontSize: 18,
    fontWeight: '700',
    marginRight: 8,
  },
  amountInput: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    paddingVertical: 0,
  },
  donateBtn: {
    height: 48,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  donateBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
  checkoutModalContainer: {
    flex: 1,
    backgroundColor: '#0f172a',
  },
  checkoutHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 14,
    backgroundColor: '#1e293b',
    borderBottomWidth: 1,
    borderBottomColor: '#334155',
  },
  checkoutHeaderTitle: {
    color: '#f8fafc',
    fontSize: 15,
    fontWeight: '700',
  },
});
