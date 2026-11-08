import React, { useState, useCallback } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Dimensions,
  RefreshControl,
  Modal,
  ActivityIndicator,
  Alert,
  Linking,
  TextInput,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { WebView } from 'react-native-webview';
import {
  X,
  Zap,
  Crown,
  Shield,
  Check,
  ArrowRight,
  FileText,
  CreditCard,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react-native';
import { useNavigation } from '@react-navigation/native';
import {
  fetchPricingPlans,
  fetchPayments,
  initializeCheckout,
  verifyCheckoutPayment,
  PricingPlan,
  PaymentItem,
  CheckoutInitializeResponse,
  getPlanLabel,
  toSafeText,
} from '../api/payments';
import { fetchProfile } from '../api/profile';
import { useAuthStore } from '../store/useAuthStore';
import { useLanguageStore } from '../store/useLanguageStore';
import { t } from '../config/translations';

const { width } = Dimensions.get('window');

const COLORS = {
  pageBg: '#f4f6f9',
  surface: '#ffffff',
  brandBlue: '#012E89',
  brandGreen: '#207450',
  brandGreenLight: '#eef8f3',
  textPrimary: '#0f172a',
  textMuted: '#64748b',
  border: '#e2e8f0',
  danger: '#ef4444',
};

export const formatNumber = (numStr: string | number | null | undefined) => {
  if (numStr === null || numStr === undefined || numStr === '') return '0';
  if (typeof numStr === 'object') {
    return formatNumber(toSafeText(numStr, '0'));
  }
  const cleaned = typeof numStr === 'string' ? numStr.replace(/,/g, '').trim() : numStr;
  const num = Number(cleaned);
  if (isNaN(num)) return String(numStr);
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.NumberFormat === 'function') {
      return new Intl.NumberFormat('en-NG').format(num);
    }
  } catch (_) {}
  return String(num);
};

export const formatPriceStr = (costStr: string | number | null | undefined) => {
  if (costStr === null || costStr === undefined) return 'Free';
  const raw = toSafeText(costStr, '').trim();
  if (!raw || raw === '0') return 'Free';
  if (raw.toLowerCase() === 'custom') return 'Custom';
  const parts = raw.split('/');
  if (parts.length > 1) {
    const first = parts[0].trim();
    const second = parts[1].trim();
    if (first.startsWith('$') || second.startsWith('#')) {
      return `${first} / ${second.replace(/^#/, '₦')}`;
    }
    const ngn = formatNumber(first);
    const usd = formatNumber(second);
    return `NGN ${ngn} / $${usd}`;
  }
  const numericVal = Number(raw.replace(/,/g, ''));
  if (!isNaN(numericVal) && numericVal > 0) {
    return `₦${formatNumber(numericVal)}`;
  }
  return formatNumber(raw);
};

export default function PaymentsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { user, updateUser } = useAuthStore();
  const { lang } = useLanguageStore();

  const [billingCycle, setBillingCycle] = useState<'monthly' | 'yearly'>('yearly');
  const [plans, setPlans] = useState<PricingPlan[]>([]);
  const [payments, setPayments] = useState<PaymentItem[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  // Active subscription state synced from /profile and /checkout/verify
  const [activePlanId, setActivePlanId] = useState<number>(
    Number(user?.user_plan?.id ?? user?.plan ?? 1)
  );
  const [activePlanName, setActivePlanName] = useState<string>(
    toSafeText(user?.user_plan?.name, 'FREE')
  );
  const [subscriptionExpiry, setSubscriptionExpiry] = useState<string>(
    toSafeText(user?.subscription, '')
  );

  // Checkout & verification states
  const [subscribingPlanId, setSubscribingPlanId] = useState<number | null>(null);
  const [checkoutSession, setCheckoutSession] = useState<
    (CheckoutInitializeResponse & { plan: PricingPlan; billing_cycle: 'monthly' | 'yearly' }) | null
  >(null);
  const [isVerifyingPayment, setIsVerifyingPayment] = useState(false);
  const [manualVerifyRef, setManualVerifyRef] = useState('');
  const [showManualVerifyBox, setShowManualVerifyBox] = useState(false);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [plansResult, payResult, profileResult] = await Promise.allSettled([
        fetchPricingPlans(),
        fetchPayments(),
        fetchProfile(),
      ]);
      const plansData = plansResult.status === 'fulfilled' ? plansResult.value : [];
      const payData = payResult.status === 'fulfilled' ? payResult.value : [];
      const profileData = profileResult.status === 'fulfilled' ? profileResult.value : null;

      const resolvedPlans = Array.isArray(plansData) ? plansData : [];
      setPlans(resolvedPlans);
      setPayments(Array.isArray(payData) ? payData : []);

      if (profileData) {
        const profPlanId = Number(
          profileData.user_plan?.id ?? profileData.user?.plan ?? user?.plan ?? 1
        );
        const matchedPlan = resolvedPlans.find((p) => Number(p.id) === profPlanId);
        const profPlanName = toSafeText(
          profileData.user_plan?.name ?? matchedPlan?.name,
          profPlanId === 1 ? 'FREE' : activePlanName
        );
        const profSub = toSafeText(profileData.user?.subscription, subscriptionExpiry);

        setActivePlanId(profPlanId);
        setActivePlanName(profPlanName);
        setSubscriptionExpiry(profSub);

        updateUser({
          plan: profPlanId,
          subscription: profSub || null,
          user_plan: profileData.user_plan || matchedPlan || { id: profPlanId, name: profPlanName },
        });
      } else if (resolvedPlans.length > 0 && user?.plan) {
        const matched = resolvedPlans.find((p) => Number(p.id) === Number(user.plan));
        if (matched) {
          setActivePlanId(Number(matched.id));
          setActivePlanName(matched.name);
        }
      }
    } catch (e) {
      console.error('Failed to load payments data', e);
    } finally {
      setIsLoading(false);
    }
  }, [activePlanName, subscriptionExpiry, updateUser, user?.plan]);

  React.useEffect(() => {
    void loadData();
  }, []);

  const handleVerifyReference = useCallback(
    async (referenceToVerify: string, closeModalOnSuccess = true) => {
      const cleanRef = String(referenceToVerify || '').trim();
      if (!cleanRef || isVerifyingPayment) return;

      setIsVerifyingPayment(true);
      try {
        const verified = await verifyCheckoutPayment(cleanRef);
        const isPaid =
          verified.status?.toLowerCase() === 'paid' ||
          verified.status?.toLowerCase() === 'success' ||
          verified.success === true;

        if (isPaid) {
          const newPlanId = Number(
            verified.user_plan?.id ?? verified.user?.plan ?? verified.item_id ?? activePlanId
          );
          const newPlanName = toSafeText(
            verified.user_plan?.name,
            plans.find((p) => Number(p.id) === newPlanId)?.name || activePlanName
          );
          const newSubExpiry = toSafeText(verified.user?.subscription, subscriptionExpiry);

          setActivePlanId(newPlanId);
          setActivePlanName(newPlanName);
          if (newSubExpiry) setSubscriptionExpiry(newSubExpiry);

          updateUser({
            ...(verified.user?.email ? { email: verified.user.email } : {}),
            ...(verified.user?.firstname || verified.user?.lastname
              ? {
                  name: `${verified.user?.firstname || ''} ${verified.user?.lastname || ''}`.trim(),
                }
              : {}),
            plan: newPlanId,
            subscription: newSubExpiry || null,
            user_plan: verified.user_plan || { id: newPlanId, name: newPlanName },
          });

          if (closeModalOnSuccess) {
            setCheckoutSession(null);
          }
          setManualVerifyRef('');
          setShowManualVerifyBox(false);
          void loadData();

          Alert.alert(
            'Subscription Active! 🎉',
            `${verified.message || 'Payment verified successfully.'}\n\n` +
              `Plan: ${newPlanName}\n` +
              (verified.billing_cycle ? `Billing Cycle: ${verified.billing_cycle}\n` : '') +
              (verified.ticket_number ? `Ticket: ${verified.ticket_number}\n` : '') +
              (newSubExpiry ? `Valid Until: ${newSubExpiry}` : ''),
            [{ text: 'Great!' }]
          );
        } else {
          Alert.alert(
            'Payment Pending',
            verified.message ||
              `Reference ${cleanRef} is currently "${verified.status || 'pending'}". If you just completed payment, please tap Verify again in a moment.`
          );
        }
      } catch (err: any) {
        const apiMsg =
          err?.response?.data?.message ||
          err?.message ||
          'Could not verify payment at this moment. Please check your reference and try again.';
        Alert.alert('Verification Notice', String(apiMsg));
      } finally {
        setIsVerifyingPayment(false);
      }
    },
    [activePlanId, activePlanName, isVerifyingPayment, loadData, plans, subscriptionExpiry, updateUser]
  );

  const handleSubscribePlan = async (plan: PricingPlan) => {
    const planTitle = getPlanLabel(plan.name ?? plan, 'Plan').toUpperCase();
    const rawCost = billingCycle === 'monthly' ? toSafeText(plan.monthly_cost, '0') : toSafeText(plan.yearly_cost, '0');

    // Enterprise / Custom plan -> Contact Sales
    if (planTitle === 'ENTERPRISE' || rawCost.toLowerCase() === 'custom') {
      Linking.openURL(
        `mailto:info@konn3ct.com?subject=${encodeURIComponent(`Enterprise Plan Inquiry (${user?.email || ''})`)}`
      ).catch(() => {
        Alert.alert('Contact Sales', 'Please reach out to info@konn3ct.com for Enterprise pricing.');
      });
      return;
    }

    // Free plan requires no checkout
    if (planTitle === 'FREE' || rawCost === '0') {
      return;
    }

    setSubscribingPlanId(plan.id);
    try {
      const initRes = await initializeCheckout({
        item_type: 'plan',
        plan_id: Number(plan.id),
        plan_name: planTitle,
        billing_cycle: billingCycle,
        currency: 'NGN',
        provider: 'paystack',
      });

      if (!initRes.payment_url) {
        throw new Error('Checkout initialization did not return a valid payment_url.');
      }

      setCheckoutSession({
        ...initRes,
        plan,
        billing_cycle: billingCycle,
      });
    } catch (err: any) {
      const errMsg =
        err?.response?.data?.message ||
        err?.message ||
        'Unable to initialize subscription checkout. Please try again.';
      Alert.alert('Checkout Error', String(errMsg));
    } finally {
      setSubscribingPlanId(null);
    }
  };

  const renderPlanCard = (plan: PricingPlan, idx: number) => {
    if (!plan || typeof plan !== 'object') return null;
    let Icon = Zap;
    let color = '#64748b';
    let target = 'For individuals & quick meetings';
    let popular = false;

    const planTitle = getPlanLabel(plan.name ?? plan, 'Plan');
    const upperName = planTitle.toUpperCase();
    const lowerName = planTitle.toLowerCase();

    if (upperName === 'STARTER' || lowerName === 'lite') {
      Icon = Crown;
      color = COLORS.brandGreen;
      target = 'For creators & growing teams';
      popular = true;
    } else if (upperName === 'PROFESSIONAL' || lowerName === 'pro') {
      Icon = Crown;
      color = COLORS.brandGreen;
      target = 'For professionals & organizations';
      popular = true;
    } else if (upperName === 'BUSINESS') {
      Icon = Shield;
      color = COLORS.brandBlue;
      target = 'For scaling enterprises & agencies';
    } else if (upperName === 'ENTERPRISE') {
      Icon = Shield;
      color = COLORS.brandBlue;
      target = 'For large organizations & custom needs';
    }

    const isCurrent =
      Number(plan.id) === Number(activePlanId) ||
      upperName === activePlanName.trim().toUpperCase() ||
      (upperName === 'FREE' && (activePlanName.toLowerCase() === 'basic' || activePlanId === 1));

    const isCustom =
      upperName === 'ENTERPRISE' ||
      toSafeText(plan.monthly_cost, '').toLowerCase() === 'custom' ||
      toSafeText(plan.yearly_cost, '').toLowerCase() === 'custom';

    const cta = isCurrent
      ? 'Current Plan'
      : isCustom
      ? 'Contact Sales'
      : `Subscribe to ${planTitle}`;

    const priceText =
      billingCycle === 'monthly'
        ? formatPriceStr(plan.monthly_cost)
        : formatPriceStr(plan.yearly_cost);

    const durationMins = Number(plan.duration || 0);
    const durationText =
      durationMins >= 1440
        ? '24 hrs (Unlimited) duration'
        : durationMins >= 60
        ? `${Math.round((durationMins / 60) * 10) / 10} hrs (${durationMins} mins) duration`
        : `${toSafeText(plan.duration, '40')} mins duration`;

    const storageVal = toSafeText(plan.cloud_storage, '0');
    const storageText =
      storageVal && storageVal !== '0'
        ? `${storageVal} Cloud Storage`
        : 'No Cloud Storage';

    const features = [
      `Up to ${toSafeText(plan.participant, '0')} Participants`,
      durationText,
      `${toSafeText(plan.rooms, '1')} Meeting ${Number(plan.rooms) === 1 ? 'Room' : 'Rooms'}`,
      `Cloud Recording (${plan.recording ? 'Yes' : 'No'})`,
      storageText,
      ...(plan.breakout_rooms ? ['Breakout Rooms'] : []),
      ...(plan.customize_link ? ['Customizable Meeting Links'] : []),
      ...(plan.access_code ? ['Room Access Code Protection'] : []),
      ...(plan.dialin ? ['Dial-in Audio Access'] : []),
      ...(plan.admin_controls ? ['Host Admin Controls'] : []),
      ...(plan.attendance ? ['Attendance Tracking & Reports'] : []),
      ...(plan.whiteboard && plan.shared_notes ? ['Interactive Whiteboard & Shared Notes'] : []),
    ];

    const isSubscribingThis = subscribingPlanId === plan.id;

    return (
      <View
        key={toSafeText(plan.id, `${planTitle}-${idx}`)}
        style={[styles.planCard, popular && styles.planCardPopular]}
      >
        {popular && (
          <View style={styles.popularBadge}>
            <Text style={styles.popularBadgeText}>
              {upperName === 'PROFESSIONAL' ? 'BEST VALUE' : 'POPULAR'}
            </Text>
          </View>
        )}
        <View style={styles.planHeader}>
          <View style={[styles.planIconBox, { backgroundColor: `${color}15` }]}>
            <Icon color={color} size={24} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.planName, { textTransform: 'capitalize' }]}>
              {planTitle.toLowerCase()}
            </Text>
            <Text style={styles.planTarget}>{target}</Text>
          </View>
        </View>

        <View style={styles.priceContainer}>
          <Text style={styles.planPrice}>{priceText}</Text>
          {priceText !== 'Free' && priceText !== '0' && priceText !== 'Custom' && (
            <Text style={styles.planDuration}>
              {' '}
              / {billingCycle === 'monthly' ? 'mo' : 'yr'}
            </Text>
          )}
        </View>

        <View style={styles.featuresList}>
          {features.map((feat: string, index: number) => (
            <View key={index} style={styles.featureItem}>
              <View
                style={[
                  styles.checkCircle,
                  {
                    backgroundColor: popular
                      ? `${COLORS.brandGreen}15`
                      : 'rgba(0,0,0,0.04)',
                  },
                ]}
              >
                <Check
                  size={12}
                  color={popular ? COLORS.brandGreen : COLORS.textMuted}
                  strokeWidth={3}
                />
              </View>
              <Text style={styles.featureText}>{feat}</Text>
            </View>
          ))}
        </View>

        <TouchableOpacity
          style={[
            styles.planBtn,
            isCurrent
              ? styles.planBtnCurrent
              : popular
              ? styles.planBtnPopular
              : styles.planBtnNormal,
          ]}
          activeOpacity={0.8}
          disabled={isCurrent || isSubscribingThis}
          onPress={() => void handleSubscribePlan(plan)}
          testID={`subscribe-plan-${plan.id}`}
        >
          {isSubscribingThis ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <>
              <Text
                style={[
                  styles.planBtnText,
                  isCurrent
                    ? styles.planBtnTextCurrent
                    : popular
                    ? styles.planBtnTextPopular
                    : styles.planBtnTextNormal,
                ]}
              >
                {cta}
              </Text>
              {!isCurrent && (
                <ArrowRight size={16} color="#fff" style={{ marginLeft: 8 }} />
              )}
            </>
          )}
        </TouchableOpacity>
      </View>
    );
  };

  const safePlans = Array.isArray(plans) ? plans : [];
  const safePayments = Array.isArray(payments) ? payments : [];

  return (
    <View style={styles.container}>
      {/* ===== HEADER ===== */}
      <View style={[styles.modalHeaderTop, { paddingTop: Math.max(insets.top, 24) }]}>
        <View style={{ flex: 1, paddingRight: 16 }}>
          <Text style={styles.modalTitle}>{t(lang, 'billingAndPlans')}</Text>
          <Text style={styles.modalSubtitle}>{t(lang, 'paymentsPageSubtitle')}</Text>
        </View>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.closeBtn}>
          <X size={24} color="#64748b" />
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: 60 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={isLoading} onRefresh={loadData} />}
      >
        {/* Active Plan Banner */}
        <View style={styles.activePlanCard}>
          <LinearGradient
            colors={[COLORS.brandGreenLight, '#ffffff']}
            start={{ x: 0, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={StyleSheet.absoluteFillObject}
            borderRadius={16}
          />
          <View style={styles.activePlanContent}>
            <View style={styles.activePlanLeft}>
              <View style={styles.activeIconBox}>
                <Zap color="#fff" size={24} />
              </View>
              <View style={{ flex: 1 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text style={styles.activePlanTitle}>
                    {toSafeText(activePlanName, 'FREE')} Plan
                  </Text>
                  <View style={styles.activeBadge}>
                    <Text style={styles.activeBadgeText}>{t(lang, 'activePlan')}</Text>
                  </View>
                </View>
                <Text style={styles.activePlanEmail}>
                  {toSafeText(user?.email, 'guest@example.com')}
                </Text>
                {Boolean(subscriptionExpiry) && (
                  <Text style={styles.activePlanExpiry}>
                    Valid until: {subscriptionExpiry}
                  </Text>
                )}
              </View>
            </View>
          </View>
        </View>

        {/* Verify Existing Reference Toggle */}
        <View style={styles.verifyRefSection}>
          <TouchableOpacity
            style={styles.verifyRefToggleBtn}
            onPress={() => setShowManualVerifyBox((v) => !v)}
            testID="toggle-manual-verify-btn"
          >
            <RefreshCw size={14} color={COLORS.brandGreen} />
            <Text style={styles.verifyRefToggleText}>
              Have a payment reference? Verify payment status
            </Text>
          </TouchableOpacity>

          {showManualVerifyBox && (
            <View style={styles.verifyRefBox}>
              <TextInput
                style={styles.verifyRefInput}
                placeholder="Enter reference (e.g. KNT-5PHYDCKMWITWBKAC)"
                placeholderTextColor="#94a3b8"
                value={manualVerifyRef}
                onChangeText={setManualVerifyRef}
                autoCapitalize="characters"
                testID="manual-verify-input"
              />
              <TouchableOpacity
                style={[
                  styles.verifyRefSubmitBtn,
                  (!manualVerifyRef.trim() || isVerifyingPayment) && { opacity: 0.6 },
                ]}
                disabled={!manualVerifyRef.trim() || isVerifyingPayment}
                onPress={() => void handleVerifyReference(manualVerifyRef, false)}
                testID="manual-verify-submit-btn"
              >
                {isVerifyingPayment ? (
                  <ActivityIndicator color="#fff" size="small" />
                ) : (
                  <Text style={styles.verifyRefSubmitText}>Verify</Text>
                )}
              </TouchableOpacity>
            </View>
          )}
        </View>

        {/* Upgrade Section */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>{t(lang, 'choosePlan')}</Text>
        </View>

        <View style={styles.tabContainer}>
          <TouchableOpacity
            style={[styles.tabBtn, billingCycle === 'monthly' && styles.tabBtnActive]}
            onPress={() => setBillingCycle('monthly')}
            testID="billing-cycle-monthly"
          >
            <Text style={[styles.tabText, billingCycle === 'monthly' && styles.tabTextActive]}>
              {t(lang, 'monthly')}
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.tabBtn, billingCycle === 'yearly' && styles.tabBtnActive]}
            onPress={() => setBillingCycle('yearly')}
            testID="billing-cycle-yearly"
          >
            <Text style={[styles.tabText, billingCycle === 'yearly' && styles.tabTextActive]}>
              {t(lang, 'yearly')}
            </Text>
          </TouchableOpacity>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.plansScroll}
          decelerationRate="fast"
          snapToInterval={width * 0.85 + 16}
        >
          {safePlans.map((plan, idx) => renderPlanCard(plan, idx))}
        </ScrollView>

        {/* Invoice History */}
        <View style={styles.sectionHeader}>
          <Text style={styles.sectionTitle}>Invoice History</Text>
        </View>

        <View style={styles.invoiceList}>
          {safePayments.length === 0 && !isLoading ? (
            <View style={{ padding: 40, alignItems: 'center' }}>
              <Text style={{ color: COLORS.textMuted }}>No payment history found.</Text>
            </View>
          ) : (
            safePayments.map((inv, i) => {
              const planLabel = getPlanLabel(inv?.plan ?? inv?.plan_name, 'Payment');
              const amountLabel = formatNumber(inv?.amount);
              const dateLabel = toSafeText(inv?.created_at ?? inv?.date, '');
              const refLabel = toSafeText(inv?.reference ?? inv?.ref, '');

              return (
                <View
                  key={toSafeText(inv?.id, String(i))}
                  style={[
                    styles.invoiceItem,
                    i === safePayments.length - 1 && { borderBottomWidth: 0 },
                  ]}
                >
                  <View style={styles.invoiceLeft}>
                    <View style={styles.invoiceIcon}>
                      <CreditCard color={COLORS.textMuted} size={20} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.invoicePlan}>{planLabel} • NGN {amountLabel}</Text>
                      <Text style={styles.invoiceMeta}>
                        {dateLabel}
                        {refLabel ? ` • ${refLabel}` : ''}
                      </Text>
                    </View>
                  </View>
                  <TouchableOpacity
                    style={styles.receiptBtn}
                    onPress={() => {
                      if (refLabel) {
                        void handleVerifyReference(refLabel, false);
                      }
                    }}
                  >
                    <FileText color={COLORS.brandBlue} size={14} />
                    <Text style={styles.receiptBtnText}>Verify / Receipt</Text>
                  </TouchableOpacity>
                </View>
              );
            })
          )}
        </View>
      </ScrollView>

      {/* ===== PAYSTACK CHECKOUT WEBVIEW MODAL ===== */}
      <Modal
        visible={Boolean(checkoutSession)}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          if (checkoutSession?.local_reference) {
            void handleVerifyReference(checkoutSession.local_reference, true);
          } else {
            setCheckoutSession(null);
          }
        }}
      >
        <View style={[styles.checkoutModalContainer, { paddingTop: Math.max(insets.top, 16) }]}>
          <View style={styles.checkoutModalHeader}>
            <View style={{ flex: 1 }}>
              <Text style={styles.checkoutModalTitle}>
                Subscribe to {toSafeText(checkoutSession?.plan?.name, 'Plan')} (
                {checkoutSession?.billing_cycle})
              </Text>
              <Text style={styles.checkoutModalSubtitle}>
                Ref: {checkoutSession?.local_reference}
                {checkoutSession?.ticket_number ? ` • ${checkoutSession.ticket_number}` : ''}
              </Text>
            </View>
            <TouchableOpacity
              style={styles.closeBtn}
              onPress={() => setCheckoutSession(null)}
              testID="close-checkout-modal-btn"
            >
              <X size={22} color="#64748b" />
            </TouchableOpacity>
          </View>

          {checkoutSession?.payment_url ? (
            <WebView
              source={{ uri: checkoutSession.payment_url }}
              style={{ flex: 1 }}
              startInLoadingState
              javaScriptEnabled
              domStorageEnabled
              onNavigationStateChange={(navState) => {
                const url = navState?.url || '';
                const lowerUrl = url.toLowerCase();
                if (
                  lowerUrl.includes('checkout/verify') ||
                  lowerUrl.includes('payment/callback') ||
                  lowerUrl.includes('payment/success') ||
                  lowerUrl.includes('standard.paystack.co/close') ||
                  (lowerUrl.includes('trxref=') && !lowerUrl.includes('checkout.paystack.com'))
                ) {
                  void handleVerifyReference(checkoutSession.local_reference, true);
                }
              }}
            />
          ) : (
            <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
              <ActivityIndicator size="large" color={COLORS.brandGreen} />
            </View>
          )}

          <View
            style={[
              styles.checkoutModalFooter,
              { paddingBottom: Math.max(insets.bottom, 16) },
            ]}
          >
            <TouchableOpacity
              style={styles.verifyPaymentCtaBtn}
              disabled={isVerifyingPayment}
              onPress={() => {
                if (checkoutSession?.local_reference) {
                  void handleVerifyReference(checkoutSession.local_reference, true);
                }
              }}
              testID="verify-checkout-payment-btn"
            >
              {isVerifyingPayment ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <>
                  <CheckCircle2 size={18} color="#fff" />
                  <Text style={styles.verifyPaymentCtaText}>
                    I&apos;ve Completed Payment — Verify Now
                  </Text>
                </>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: COLORS.pageBg,
  },

  // Header
  modalHeaderTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 24,
    paddingBottom: 16,
    backgroundColor: '#fff',
    borderBottomWidth: 1,
    borderBottomColor: '#f1f5f9',
    zIndex: 10,
  },
  modalTitle: { fontSize: 24, fontWeight: '900', color: '#0f172a', letterSpacing: -0.5 },
  modalSubtitle: { fontSize: 14, color: '#64748b', marginTop: 4, lineHeight: 20 },
  closeBtn: { padding: 8, backgroundColor: '#f1f5f9', borderRadius: 12 },

  // Main Content
  scrollContent: {
    paddingTop: 24,
  },

  activePlanCard: {
    marginHorizontal: 20,
    marginBottom: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(32, 116, 80, 0.2)',
    overflow: 'hidden',
  },
  activePlanContent: {
    padding: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  activePlanLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
  },
  activeIconBox: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: COLORS.brandGreen,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: COLORS.brandGreen,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
  },
  activePlanTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  activeBadge: {
    backgroundColor: 'rgba(32, 116, 80, 0.1)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  activeBadgeText: {
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.brandGreen,
  },
  activePlanEmail: {
    fontSize: 13,
    color: COLORS.textMuted,
    fontWeight: '500',
    marginTop: 2,
  },
  activePlanExpiry: {
    fontSize: 12,
    color: COLORS.brandGreen,
    fontWeight: '600',
    marginTop: 4,
  },

  verifyRefSection: {
    marginHorizontal: 20,
    marginBottom: 24,
  },
  verifyRefToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
  },
  verifyRefToggleText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.brandGreen,
  },
  verifyRefBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 8,
  },
  verifyRefInput: {
    flex: 1,
    height: 44,
    backgroundColor: '#fff',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: 12,
    fontSize: 13,
    color: COLORS.textPrimary,
  },
  verifyRefSubmitBtn: {
    height: 44,
    paddingHorizontal: 18,
    backgroundColor: COLORS.brandGreen,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  verifyRefSubmitText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },

  sectionHeader: {
    paddingHorizontal: 20,
    marginBottom: 16,
  },
  sectionTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },

  tabContainer: {
    flexDirection: 'row',
    marginHorizontal: 20,
    backgroundColor: 'rgba(0,0,0,0.04)',
    borderRadius: 12,
    padding: 4,
    marginBottom: 20,
  },
  tabBtn: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 8,
  },
  tabBtnActive: {
    backgroundColor: COLORS.surface,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 4,
    elevation: 2,
  },
  tabText: {
    fontSize: 14,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  tabTextActive: {
    color: COLORS.textPrimary,
    fontWeight: '700',
  },

  plansScroll: {
    paddingHorizontal: 20,
    paddingBottom: 20,
    gap: 16,
  },
  planCard: {
    width: width * 0.85,
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.05)',
    padding: 24,
    position: 'relative',
  },
  planCardPopular: {
    borderColor: 'rgba(32, 116, 80, 0.3)',
    shadowColor: COLORS.brandGreen,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.1,
    shadowRadius: 24,
    elevation: 8,
  },
  popularBadge: {
    position: 'absolute',
    top: 0,
    right: 0,
    backgroundColor: COLORS.brandGreen,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomLeftRadius: 16,
    borderTopRightRadius: 19,
  },
  popularBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  planHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginBottom: 20,
  },
  planIconBox: {
    width: 48,
    height: 48,
    borderRadius: 12,
    justifyContent: 'center',
    alignItems: 'center',
  },
  planName: {
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  planTarget: {
    fontSize: 13,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  priceContainer: {
    flexDirection: 'row',
    alignItems: 'baseline',
    flexWrap: 'wrap',
    marginBottom: 24,
  },
  planPrice: {
    fontSize: 22,
    fontWeight: '900',
    color: COLORS.textPrimary,
  },
  planDuration: {
    fontSize: 16,
    color: COLORS.textMuted,
    fontWeight: '600',
  },
  featuresList: {
    gap: 12,
    marginBottom: 32,
  },
  featureItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  checkCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
  },
  featureText: {
    fontSize: 14,
    color: COLORS.textMuted,
    fontWeight: '500',
  },
  planBtn: {
    flexDirection: 'row',
    justifyContent: 'center',
    alignItems: 'center',
    height: 52,
    borderRadius: 14,
  },
  planBtnCurrent: {
    backgroundColor: 'rgba(0,0,0,0.04)',
  },
  planBtnPopular: {
    backgroundColor: COLORS.brandGreen,
    shadowColor: COLORS.brandGreen,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.2,
    shadowRadius: 8,
  },
  planBtnNormal: {
    backgroundColor: COLORS.brandBlue,
  },
  planBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
  planBtnTextCurrent: { color: COLORS.textMuted },
  planBtnTextPopular: { color: '#fff' },
  planBtnTextNormal: { color: '#fff' },

  invoiceList: {
    marginHorizontal: 20,
    backgroundColor: COLORS.surface,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.05)',
    overflow: 'hidden',
  },
  invoiceItem: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0,0,0,0.05)',
  },
  invoiceLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    paddingRight: 8,
  },
  invoiceIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: 'rgba(0,0,0,0.03)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  invoicePlan: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  invoiceMeta: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  receiptBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 8,
    backgroundColor: 'rgba(1, 46, 137, 0.05)',
  },
  receiptBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.brandBlue,
  },

  // Checkout Modal
  checkoutModalContainer: {
    flex: 1,
    backgroundColor: '#fff',
  },
  checkoutModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  checkoutModalTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  checkoutModalSubtitle: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  checkoutModalFooter: {
    paddingHorizontal: 20,
    paddingTop: 12,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: '#fff',
  },
  verifyPaymentCtaBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    height: 50,
    borderRadius: 12,
    backgroundColor: COLORS.brandGreen,
  },
  verifyPaymentCtaText: {
    color: '#fff',
    fontSize: 15,
    fontWeight: '700',
  },
});
