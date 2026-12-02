import React, { useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  TouchableOpacity,
  Platform,
  Modal,
  Pressable,
  TextInput,
  Alert,
  ActivityIndicator,
  KeyboardAvoidingView,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  X,
  Globe,
  SunMedium,
  Moon,
  MonitorSmartphone,
  ChevronDown,
  Check,
  Trash2,
  AlertTriangle,
} from 'lucide-react-native';
import { useLanguageStore } from '../store/useLanguageStore';
import { t, SUPPORTED_LANGUAGES } from '../config/translations';
import { useNavigation } from '@react-navigation/native';
import { APP_CONFIG } from '../config/appConfig';
import { useAuthStore } from '../store/useAuthStore';
import { deleteAccount } from '../api/profile';

const COLORS = {
  pageBg: '#f4f6f9',
  surface: '#ffffff',
  brandBlue: '#012E89',
  brandGreen: '#207450',
  textPrimary: '#0f172a',
  textMuted: '#64748b',
  border: '#e2e8f0',
  danger: '#ef4444',
};

const THEMES = [
  { id: 'light', titleKey: 'light', descKey: 'light_desc', icon: SunMedium },
  { id: 'dark', titleKey: 'dark', descKey: 'dark_desc', icon: Moon },
  { id: 'system', titleKey: 'system', descKey: 'system_desc', icon: MonitorSmartphone },
];

const LANGUAGES = SUPPORTED_LANGUAGES;

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation();
  const { user, logout } = useAuthStore();
  const [activeTheme, setActiveTheme] = useState('system');
  const [langPickerVisible, setLangPickerVisible] = useState(false);
  const [deleteModalVisible, setDeleteModalVisible] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [isDeletingAccount, setIsDeletingAccount] = useState(false);
  const { lang, setLang } = useLanguageStore();
  const activeLanguage = LANGUAGES.find((l) => l.id === lang) ?? LANGUAGES[0];
  const email = user?.email || 'user@example.com';

  const handleOpenDeleteModal = () => {
    setDeleteConfirmText('');
    setDeleteModalVisible(true);
  };

  const submitDeleteAccount = async () => {
    if (deleteConfirmText.trim().toUpperCase() !== 'DELETE') {
      Alert.alert('Confirmation Required', 'Please type DELETE to confirm permanent account deletion.');
      return;
    }
    setIsDeletingAccount(true);
    try {
      await deleteAccount({ email });
      setDeleteModalVisible(false);
      setDeleteConfirmText('');
      Alert.alert(
        t(lang, 'account_deleted'),
        t(lang, 'account_deleted_desc'),
        [{ text: 'OK', onPress: () => logout() }],
        { cancelable: false }
      );
      logout();
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Failed to delete account. Please try again.');
    } finally {
      setIsDeletingAccount(false);
    }
  };

  return (
    <View style={styles.container}>
      {/* ===== HEADER ===== */}
      <View style={[styles.modalHeaderTop, { paddingTop: Platform.OS === 'android' ? Math.max(insets.top, 24) : 24 }]}>
        <View style={{ flex: 1, paddingRight: 16 }}>
          <Text style={styles.modalTitle}>{t(lang, 'settings')}</Text>
          <Text style={styles.modalSubtitle}>{t(lang, 'settings_subtitle')}</Text>
        </View>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.closeBtn}>
          <X size={24} color="#64748b" />
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={[styles.scrollContent, { paddingBottom: 60 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t(lang, 'general')}</Text>

          {/* Language Selection */}
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <View>
                <Text style={styles.cardTitle}>{t(lang, 'language')}</Text>
                <Text style={styles.cardDesc}>{t(lang, 'language_desc')}</Text>
              </View>
            </View>

            <TouchableOpacity
              style={styles.dropdownBtn}
              activeOpacity={0.7}
              onPress={() => setLangPickerVisible(true)}
            >
              <Globe size={18} color={COLORS.textMuted} />
              <View style={{ flex: 1, marginLeft: 12 }}>
                <Text style={styles.dropdownText}>{activeLanguage.label}</Text>
                {activeLanguage.native !== activeLanguage.label && (
                  <Text style={styles.dropdownNative}>{activeLanguage.native}</Text>
                )}
              </View>
              <ChevronDown size={18} color={COLORS.textMuted} />
            </TouchableOpacity>
          </View>

          {/* Appearance Selection */}
          {!APP_CONFIG.GOV_LOGIN && (
            <View style={styles.card}>
              <View style={styles.cardHeader}>
                <View>
                  <Text style={styles.cardTitle}>{t(lang, 'appearance')}</Text>
                  <Text style={styles.cardDesc}>{t(lang, 'appearance_desc')}</Text>
                </View>
              </View>

              <View style={styles.themeContainer}>
                {THEMES.map((theme) => {
                  const isSelected = activeTheme === theme.id;
                  const Icon = theme.icon;

                  return (
                    <TouchableOpacity
                      key={theme.id}
                      style={[styles.themeCard, isSelected && styles.themeCardActive]}
                      activeOpacity={0.8}
                      onPress={() => setActiveTheme(theme.id)}
                    >
                      <View style={styles.themeCardHeader}>
                        <View style={[styles.iconBox, isSelected && styles.iconBoxActive]}>
                          <Icon size={20} color={isSelected ? '#fff' : COLORS.textMuted} />
                        </View>
                        <View style={[styles.radioOuter, isSelected && styles.radioOuterActive]}>
                          {isSelected && <View style={styles.radioInner} />}
                        </View>
                      </View>
                      <Text style={[styles.themeTitle, isSelected && styles.themeTitleActive]}>
                        {t(lang, theme.titleKey)}
                      </Text>
                      <Text style={styles.themeDesc}>{t(lang, theme.descKey)}</Text>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </View>
          )}

          {/* Danger Zone / Account Deletion (Apple Guideline 5.1.1(v)) */}
          <Text style={[styles.sectionTitle, { color: COLORS.danger, marginTop: 8 }]}>{t(lang, 'danger_zone')}</Text>
          <View testID="settings-delete-account-card" style={[styles.card, { borderColor: 'rgba(239,68,68,0.25)' }]}>
            <View style={styles.cardHeader}>
              <View style={{ flex: 1 }}>
                <Text style={[styles.cardTitle, { color: COLORS.danger }]}>{t(lang, 'delete_account')}</Text>
                <Text style={styles.cardDesc}>{t(lang, 'delete_account_desc')}</Text>
              </View>
            </View>
            <TouchableOpacity
              testID="settings-delete-account-btn"
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                backgroundColor: COLORS.danger,
                borderRadius: 12,
                height: 48,
                paddingHorizontal: 16,
              }}
              activeOpacity={0.8}
              onPress={handleOpenDeleteModal}
            >
              <Trash2 size={18} color="#ffffff" />
              <Text style={{ color: '#ffffff', fontSize: 15, fontWeight: '700' }}>
                {t(lang, 'delete_account')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>

      {/* ===== DELETE ACCOUNT CONFIRMATION MODAL ===== */}
      <Modal
        visible={deleteModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteModalVisible(false)}
      >
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
          <Pressable style={styles.langOverlay} onPress={() => !isDeletingAccount && setDeleteModalVisible(false)}>
            <Pressable
              testID="settings-delete-account-modal"
              style={[styles.langSheet, { paddingBottom: Math.max(insets.bottom, 24) }]}
              onPress={() => {}}
            >
              <View style={styles.langHandle} />
              <Text style={[styles.langSheetTitle, { color: COLORS.danger }]}>{t(lang, 'delete_account')}</Text>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'flex-start',
                  backgroundColor: '#fef2f2',
                  borderColor: '#fecaca',
                  borderWidth: 1,
                  borderRadius: 12,
                  padding: 14,
                  marginTop: 8,
                  marginBottom: 16,
                  gap: 10,
                }}
              >
                <AlertTriangle color={COLORS.danger} size={22} style={{ marginTop: 2 }} />
                <Text style={{ flex: 1, fontSize: 13, lineHeight: 19, color: '#991b1b', fontWeight: '500' }}>
                  {t(lang, 'delete_account_warning')}
                </Text>
              </View>

              <Text style={{ fontSize: 12, fontWeight: '600', color: COLORS.textMuted, marginBottom: 6 }}>
                {t(lang, 'type_delete_to_confirm')} ({email})
              </Text>
              <TextInput
                testID="settings-delete-account-confirm-input"
                style={{
                  height: 48,
                  backgroundColor: '#f8fafc',
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: COLORS.border,
                  paddingHorizontal: 16,
                  marginBottom: 16,
                  color: COLORS.textPrimary,
                  fontSize: 15,
                  fontWeight: '600',
                }}
                value={deleteConfirmText}
                onChangeText={setDeleteConfirmText}
                placeholder="DELETE"
                placeholderTextColor={COLORS.textMuted}
                autoCapitalize="characters"
                autoCorrect={false}
              />

              <TouchableOpacity
                testID="settings-confirm-delete-account-btn"
                style={{
                  height: 52,
                  borderRadius: 14,
                  backgroundColor: COLORS.danger,
                  justifyContent: 'center',
                  alignItems: 'center',
                  marginBottom: 10,
                  opacity: deleteConfirmText.trim().toUpperCase() === 'DELETE' && !isDeletingAccount ? 1 : 0.5,
                }}
                activeOpacity={0.8}
                disabled={deleteConfirmText.trim().toUpperCase() !== 'DELETE' || isDeletingAccount}
                onPress={submitDeleteAccount}
              >
                {isDeletingAccount ? (
                  <ActivityIndicator color="#ffffff" />
                ) : (
                  <Text style={{ fontSize: 15, fontWeight: '700', color: '#ffffff' }}>
                    {t(lang, 'permanently_delete_account')}
                  </Text>
                )}
              </TouchableOpacity>

              <TouchableOpacity
                testID="settings-cancel-delete-account-btn"
                style={styles.langCancelBtn}
                activeOpacity={0.8}
                disabled={isDeletingAccount}
                onPress={() => setDeleteModalVisible(false)}
              >
                <Text style={styles.langCancelText}>{t(lang, 'cancel')}</Text>
              </TouchableOpacity>
            </Pressable>
          </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* ===== LANGUAGE PICKER BOTTOM SHEET ===== */}
      <Modal
        visible={langPickerVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setLangPickerVisible(false)}
      >
        <Pressable style={styles.langOverlay} onPress={() => setLangPickerVisible(false)}>
          <Pressable style={[styles.langSheet, { paddingBottom: Math.max(insets.bottom, 24) }]} onPress={() => {}}>
            <View style={styles.langHandle} />

            <Text style={styles.langSheetTitle}>{t(lang, 'select_language')}</Text>
            <Text style={styles.langSheetSubtitle}>{t(lang, 'language_desc')}</Text>

            <ScrollView
              style={{ maxHeight: 380 }}
              contentContainerStyle={styles.langList}
              showsVerticalScrollIndicator={true}
            >
              {LANGUAGES.map((option) => {
                const isSelected = activeLanguage.id === option.id;
                return (
                  <TouchableOpacity
                    key={option.id}
                    style={[styles.langRow, isSelected && styles.langRowActive]}
                    activeOpacity={0.7}
                    onPress={() => {
                      setLang(option.id);
                      setLangPickerVisible(false);
                    }}
                  >
                    <View style={styles.langRowLeft}>
                      <View style={[styles.langDot, isSelected && styles.langDotActive]}>
                        <Globe size={16} color={isSelected ? '#fff' : COLORS.textMuted} />
                      </View>
                      <View>
                        <Text style={[styles.langLabel, isSelected && styles.langLabelActive]}>
                          {option.label}
                        </Text>
                        {option.native !== option.label && (
                          <Text style={styles.langNative}>{option.native}</Text>
                        )}
                      </View>
                    </View>
                    {isSelected && (
                      <View style={styles.langCheckCircle}>
                        <Check size={14} color="#fff" strokeWidth={3} />
                      </View>
                    )}
                  </TouchableOpacity>
                );
              })}
            </ScrollView>

            <TouchableOpacity
              style={styles.langCancelBtn}
              activeOpacity={0.8}
              onPress={() => setLangPickerVisible(false)}
            >
              <Text style={styles.langCancelText}>{t(lang, 'cancel')}</Text>
            </TouchableOpacity>
          </Pressable>
        </Pressable>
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
  scrollContent: { paddingTop: 24 },
  section: { paddingHorizontal: 20, gap: 16 },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: COLORS.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 4,
    marginLeft: 4,
  },
  card: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.04)',
    padding: 20,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.03,
    shadowRadius: 8,
    elevation: 2,
    marginBottom: 8,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: 20,
  },
  cardTitle: {
    fontSize: 18,
    fontWeight: '800',
    color: COLORS.textPrimary,
    marginBottom: 4,
  },
  cardDesc: {
    fontSize: 14,
    color: COLORS.textMuted,
    lineHeight: 20,
  },

  // Language Dropdown Button
  dropdownBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(0,0,0,0.02)',
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.05)',
    borderRadius: 12,
    paddingHorizontal: 16,
    height: 56,
  },
  dropdownText: {
    fontSize: 15,
    fontWeight: '600',
    color: COLORS.textPrimary,
  },
  dropdownNative: {
    fontSize: 12,
    color: COLORS.textMuted,
    marginTop: 1,
  },

  // Language Picker Modal
  langOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'flex-end',
  },
  langSheet: {
    backgroundColor: '#fff',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingTop: 12,
    paddingHorizontal: 20,
  },
  langHandle: {
    width: 40,
    height: 4,
    borderRadius: 2,
    backgroundColor: '#e2e8f0',
    alignSelf: 'center',
    marginBottom: 20,
  },
  langSheetTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: COLORS.textPrimary,
    marginBottom: 4,
  },
  langSheetSubtitle: {
    fontSize: 14,
    color: COLORS.textMuted,
    marginBottom: 20,
  },
  langList: {
    gap: 10,
    marginBottom: 20,
  },
  langRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: 'rgba(0,0,0,0.02)',
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.05)',
    borderRadius: 16,
    paddingVertical: 14,
    paddingHorizontal: 16,
  },
  langRowActive: {
    backgroundColor: 'rgba(32,116,80,0.06)',
    borderColor: 'rgba(32,116,80,0.25)',
  },
  langRowLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  langDot: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
    justifyContent: 'center',
    alignItems: 'center',
  },
  langDotActive: {
    backgroundColor: COLORS.brandGreen,
  },
  langLabel: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
  },
  langLabelActive: {
    color: COLORS.brandGreen,
  },
  langNative: {
    fontSize: 13,
    color: COLORS.textMuted,
    marginTop: 2,
  },
  langCheckCircle: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: COLORS.brandGreen,
    justifyContent: 'center',
    alignItems: 'center',
  },
  langCancelBtn: {
    height: 52,
    borderRadius: 14,
    borderWidth: 1.5,
    borderColor: COLORS.border,
    justifyContent: 'center',
    alignItems: 'center',
  },
  langCancelText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.textMuted,
  },

  // Themes
  themeContainer: { gap: 12 },
  themeCard: {
    backgroundColor: 'rgba(0,0,0,0.01)',
    borderWidth: 1,
    borderColor: 'rgba(0,0,0,0.05)',
    borderRadius: 16,
    padding: 16,
  },
  themeCardActive: {
    backgroundColor: 'rgba(32, 116, 80, 0.05)',
    borderColor: 'rgba(32, 116, 80, 0.2)',
  },
  themeCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  iconBox: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: '#f1f5f9',
    justifyContent: 'center',
    alignItems: 'center',
  },
  iconBoxActive: { backgroundColor: COLORS.brandGreen },
  radioOuter: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: COLORS.textMuted,
    justifyContent: 'center',
    alignItems: 'center',
  },
  radioOuterActive: { borderColor: COLORS.brandGreen },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.brandGreen,
  },
  themeTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: 2,
  },
  themeTitleActive: { color: COLORS.brandGreen },
  themeDesc: {
    fontSize: 13,
    color: COLORS.textMuted,
    lineHeight: 18,
  },
});
