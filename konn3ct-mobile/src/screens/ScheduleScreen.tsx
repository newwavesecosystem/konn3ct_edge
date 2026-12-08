import React, { useState, useCallback } from 'react';
import { 
  View, Text, StyleSheet, TouchableOpacity, FlatList, 
  ActivityIndicator, Modal, TextInput, Alert, Platform,
  ScrollView 
} from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-aware-scroll-view';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { 
  Calendar, Plus, X, Clock, Video, MonitorPlay, 
  AlignLeft, Globe, Mail, Check, Users, ChevronDown, Search 
} from 'lucide-react-native';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useFocusEffect } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RootStackParamList } from '../../App';
import { apiClient } from '../api/client';
import { createSchedule, cancelSchedule } from '../api/schedule';
import { fetchUpcomingMeetings } from '../api/dashboard';
import { syncMeetingReminders } from '../services/MeetingReminderService';
import { fetchMyRooms } from '../api/rooms';
import { useAuthStore } from '../store/useAuthStore';
import { useLanguageStore } from '../store/useLanguageStore';
import { t } from '../config/translations';

type Props = {
  navigation: NativeStackNavigationProp<RootStackParamList, 'MainTabs'>;
  route?: any;
};

export default function ScheduleScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const user = useAuthStore(state => state.user);
  const { lang } = useLanguageStore();
  
  const [meetings, setMeetings] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  
  // Modal states
  const [modalVisible, setModalVisible] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Form states
  const [mode, setMode] = useState<'meeting' | 'webinar'>('meeting');
  const [title, setTitle] = useState('');
  const [hostname, setHostname] = useState('');
  const [additional, setAdditional] = useState('');
  const [recurrence, setRecurrence] = useState('once');
  const [date, setDate] = useState(new Date());
  
  const [rooms, setRooms] = useState<any[]>([]);
  const [roomId, setRoomId] = useState('');
  const [showRoomSelect, setShowRoomSelect] = useState(false);
  const [roomSearch, setRoomSearch] = useState('');

  const filteredRooms = React.useMemo(() => {
    if (!roomSearch.trim()) return rooms;
    const q = roomSearch.toLowerCase();
    return rooms.filter(r => (r.name || `Room ${r.id}`).toLowerCase().includes(q));
  }, [rooms, roomSearch]);

  const [timezone] = useState(() => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    } catch {
      return 'UTC';
    }
  });

  const [guestEmail, setGuestEmail] = useState('');
  const [guests, setGuests] = useState<string[]>([]);

  const [showDatePicker, setShowDatePicker] = useState(false);
  const [showTimePicker, setShowTimePicker] = useState(false);

  const fetchData = async () => {
    try {
      const [meetRes, roomsRes] = await Promise.all([
        fetchUpcomingMeetings().catch(() => []),
        fetchMyRooms().catch(() => [])
      ]);
      const upcomingList = Array.isArray(meetRes) ? meetRes : [];
      setMeetings(upcomingList);
      void syncMeetingReminders(upcomingList);
      
      const parsedRooms = Array.isArray(roomsRes) ? roomsRes : roomsRes?.data || [];
      setRooms(parsedRooms);
      
      if (route?.params?.prefillRoomId) {
        setRoomId(route.params.prefillRoomId);
        setModalVisible(true);
        // Clear param to prevent reopening on subsequent focuses
        navigation.setParams({ prefillRoomId: undefined });
      } else if (parsedRooms.length > 0 && !roomId) {
        setRoomId(parsedRooms[0].id);
      }
    } catch (e) {
      console.error("Failed to fetch data", e);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      fetchData();
    }, [])
  );

  const handleRefresh = () => {
    setIsRefreshing(true);
    fetchData();
  };

  const addGuest = () => {
    const email = guestEmail.trim();
    if (!email) return;
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      Alert.alert("Invalid Email", "Please enter a valid email address.");
      return;
    }
    if (!guests.includes(email)) {
      setGuests([...guests, email]);
    }
    setGuestEmail('');
  };

  const removeGuest = (email: string) => {
    setGuests(guests.filter(g => g !== email));
  };

  const handleSchedule = async () => {
    if (!title.trim() || !hostname.trim() || !roomId) {
      Alert.alert("Required Fields", "Please fill in Session Title, Hostname, and select a Room.");
      return;
    }
    setIsSubmitting(true);
    try {
      // Create end time (default to 1 hour after start)
      const endDate = new Date(date);
      endDate.setHours(endDate.getHours() + 1);

      // Format local YYYY-MM-DD and HH:mm without UTC date-shift
      const pad2 = (n: number) => String(n).padStart(2, '0');
      const localDateStr = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
      const localFromTime = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
      const localToTime = `${pad2(endDate.getHours())}:${pad2(endDate.getMinutes())}`;

      await createSchedule({
        title: title.trim(),
        hostname: hostname.trim(),
        description: additional.trim(),
        room_id: roomId,
        recurrence: recurrence,
        date: localDateStr,
        fromtime: localFromTime,
        totime: localToTime,
        timezone,
        guest: guests.length > 0 ? guests.join(',') : (user?.email || 'host@konn3ct.net'),
      });

      // Immediately schedule offline 30m & 5m reminders including the newly created session
      const selectedRoomObj = rooms.find((r) => String(r.id) === String(roomId));
      const newlyScheduledMeeting = {
        id: `local-${Date.now()}`,
        title: title.trim(),
        hostname: hostname.trim(),
        room_id: roomId,
        roomId: selectedRoomObj?.url || String(roomId),
        roomname: selectedRoomObj?.name || '',
        date: localDateStr,
        time: localFromTime,
      };
      void syncMeetingReminders([newlyScheduledMeeting, ...meetings]);

      // Clean success path
      setModalVisible(false);
      resetForm();
      fetchData();
      Alert.alert(
        "Success",
        "Session scheduled successfully! Offline reminders are set for 30 mins and 5 mins before start."
      );
    } catch (e: any) {
      const status: number = e.response?.status ?? 0;

      console.warn('[ScheduleScreen] createSchedule error:', {
        status,
        data: JSON.stringify(e.response?.data),
        message: e.message,
      });

      // Show the specific error from the server
      const msg =
        e.response?.data?.message ||
        e.response?.data?.error ||
        e.message ||
        "Failed to schedule session. Please try again.";
      Alert.alert("Error", msg);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleCancelSchedule = async (id: string | number) => {
    Alert.alert("Cancel Session", "Are you sure you want to cancel this scheduled session?", [
      { text: "No", style: "cancel" },
      { 
        text: "Yes, Cancel", 
        style: "destructive",
        onPress: async () => {
          try {
            await cancelSchedule(id);
            fetchData();
            Alert.alert("Success", "Session cancelled.");
          } catch (e: any) {
            Alert.alert("Error", e.response?.data?.message || "Failed to cancel session.");
          }
        }
      }
    ]);
  };

  const resetForm = () => {
    setTitle('');
    setHostname('');
    setAdditional('');
    setDate(new Date());
    setGuests([]);
    setGuestEmail('');
    setMode('meeting');
    setRecurrence('once');
    setShowRoomSelect(false);
    setRoomSearch('');
  };

  const renderMeetingItem = ({ item }: { item: any }) => {
    const rawTime = item.start_time || item.startTime || item.date || new Date().toISOString();
    
    let meetDate = new Date();
    if (rawTime) {
      // Handle YYYY-MM-DD format correctly in local time avoiding timezone shift
      const parsed = rawTime.includes('T') ? new Date(rawTime) : new Date(rawTime.replace(/-/g, '/'));
      if (!isNaN(parsed.getTime())) {
        meetDate = parsed;
      }
    }

    const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
    
    const dayName = DAYS[meetDate.getDay()];
    const fullMonthName = MONTHS[meetDate.getMonth()];
    const year = meetDate.getFullYear();
    const dateOfM = meetDate.getDate();

    const fullDateDisplay = `${dayName}, ${fullMonthName} ${dateOfM}, ${year}`;
    
    // Safely parse time if `time` or `fromtime` is provided natively by the endpoint
    let timeDisplay = meetDate.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
    if (item.time || item.fromtime) {
      const t = item.time || item.fromtime;
      if (t && t.includes(':')) {
        const parts = t.split(':');
        let h = parseInt(parts[0], 10);
        const m = parts[1];
        const ampm = h >= 12 ? 'PM' : 'AM';
        h = h % 12;
        h = h ? h : 12; // the hour '0' should be '12'
        timeDisplay = `${h}:${m} ${ampm}`;
      } else if (t) {
        timeDisplay = t;
      }
    }

    const roomSlug = (item.roomlink && typeof item.roomlink === 'string') 
      ? item.roomlink.split('/').pop() 
      : (item.room?.url || item.room?.slug || item.url || item.slug || String(item.room_id || item.roomId || item.id));

    return (
      <View style={styles.card}>
        <View style={styles.cardHeader}>
          <View style={{ flex: 1 }}>
            <Text style={styles.cardTitle} numberOfLines={1}>{item.title || 'Untitled Session'}</Text>
            <Text style={styles.cardSubtitle} numberOfLines={1}>Room: {item.roomname || item.room?.name || 'Unknown'}</Text>
            
            <View style={[styles.timeRow, { marginTop: 12 }]}>
              <Calendar size={14} color="#207450" />
              <Text style={[styles.timeText, { color: '#207450', fontWeight: 'bold' }]}>{fullDateDisplay}</Text>
            </View>
            
            <View style={[styles.timeRow, { marginTop: 6 }]}>
              <Clock size={14} color="#64748b" />
              <Text style={styles.timeText}>{timeDisplay}</Text>
            </View>

            {item.recurrence && item.recurrence !== 'once' && (
              <Text style={{ fontSize: 10, color: '#207450', marginTop: 8, fontWeight: '600', textTransform: 'capitalize' }}>
                Repeats: {item.recurrence}
              </Text>
            )}
          </View>
        </View>
        <View style={styles.cardFooter}>
          {/* <TouchableOpacity 
            style={[styles.actionBtn, styles.cancelActionBtn]}
            onPress={() => handleCancelSchedule(item.id)}
            activeOpacity={0.7}
          >
            <Text style={styles.cancelActionText}>Cancel</Text>
          </TouchableOpacity> */}
          <TouchableOpacity 
            style={[styles.actionBtn, styles.joinActionBtn]}
            onPress={() => navigation.navigate('Lobby', { roomId: String(roomSlug) })}
            activeOpacity={0.7}
          >
            <Video size={18} color="white" />
            <Text style={styles.joinActionText}>Join</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  const selectedRoom = rooms.find(r => String(r.id) === String(roomId));

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <View>
          <Text style={styles.title}>{t(lang, 'schedule')}</Text>
          <Text style={styles.subtitle}>{t(lang, 'scheduleSubtitle')}</Text>
        </View>
        <TouchableOpacity 
          style={styles.fab}
          onPress={() => setModalVisible(true)}
          testID="schedule-fab"
        >
          <Plus color="white" size={24} />
        </TouchableOpacity>
      </View>

      {isLoading ? (
        <ActivityIndicator size="large" color="#207450" style={{ marginTop: 40 }} />
      ) : (
        <FlatList
          data={meetings}
          renderItem={renderMeetingItem}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          refreshing={isRefreshing}
          onRefresh={handleRefresh}
          ListEmptyComponent={
            <View style={styles.emptyState}>
              <Calendar size={48} color="#cbd5e1" />
              <Text style={styles.emptyTitle}>{t(lang, 'noUpcomingMeetings')}</Text>
              <Text style={styles.emptySubtitle}>{t(lang, 'tapPlusToSchedule')}</Text>
            </View>
          }
        />
      )}

      {/* Comprehensive Schedule Modal */}
      <Modal
        visible={modalVisible}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => {
          setModalVisible(false);
          resetForm();
        }}
      >
        <View style={styles.modalContainer}>
          <View style={styles.modalHeaderTop}>
            <View>
              <Text style={styles.modalTitle}>Schedule Session</Text>
              <Text style={styles.modalSubtitle}>Set up a new meeting or webinar.</Text>
            </View>
            <TouchableOpacity onPress={() => {
              setModalVisible(false);
              resetForm();
            }} style={styles.closeBtn}>
              <X size={24} color="#64748b" />
            </TouchableOpacity>
          </View>

          <KeyboardAwareScrollView
            contentContainerStyle={styles.modalScrollContent}
            showsVerticalScrollIndicator={false}
            enableOnAndroid={true}
            extraScrollHeight={120}
            keyboardShouldPersistTaps="handled"
            enableAutomaticScroll={true}
          >
            {/* Mode Selection */}
            <View style={styles.modeContainer}>
              <TouchableOpacity
                style={[styles.modeBtn, mode === 'meeting' && styles.modeBtnActive]}
                onPress={() => setMode('meeting')}
                activeOpacity={0.8}
              >
                <View style={[styles.modeIconBox, mode === 'meeting' ? {backgroundColor: '#207450'} : {backgroundColor: '#f1f5f9'}]}>
                  <Video size={20} color={mode === 'meeting' ? '#fff' : '#64748b'} />
                </View>
                <Text style={[styles.modeTitle, mode === 'meeting' && {color: '#207450'}]}>Meeting</Text>
                <Text style={styles.modeDesc}>Highly interactive, best for team syncs.</Text>
                {mode === 'meeting' && <View style={styles.modeCheck}><Check size={14} color="#207450" /></View>}
              </TouchableOpacity>

              <TouchableOpacity
                style={[styles.modeBtn, mode === 'webinar' && styles.modeBtnActiveWebinar]}
                onPress={() => setMode('webinar')}
                activeOpacity={0.8}
              >
                <View style={[styles.modeIconBox, mode === 'webinar' ? {backgroundColor: '#0284c7'} : {backgroundColor: '#f1f5f9'}]}>
                  <MonitorPlay size={20} color={mode === 'webinar' ? '#fff' : '#64748b'} />
                </View>
                <Text style={[styles.modeTitle, mode === 'webinar' && {color: '#0284c7'}]}>Webinar</Text>
                <Text style={styles.modeDesc}>View-only attendees, best for broadcasts.</Text>
                {mode === 'webinar' && <View style={styles.modeCheck}><Check size={14} color="#0284c7" /></View>}
              </TouchableOpacity>
            </View>

            {/* Basic Details Section */}
            <View style={styles.sectionCard}>
              <Text style={styles.sectionHeading}>Basic Details</Text>
              
              <View style={styles.formGroup}>
                <Text style={styles.label}>Session Title <Text style={styles.asterisk}>*</Text></Text>
                <TextInput
                  style={styles.input}
                  placeholder="e.g. Weekly Product Sync"
                  value={title}
                  onChangeText={setTitle}
                  placeholderTextColor="#94a3b8"
                  testID="schedule-title-input"
                />
              </View>

              <View style={styles.formGroup}>
                <Text style={styles.label}>Hostname <Text style={styles.asterisk}>*</Text></Text>
                <TextInput
                  style={styles.input}
                  placeholder="e.g. John Doe"
                  value={hostname}
                  onChangeText={setHostname}
                  placeholderTextColor="#94a3b8"
                  testID="schedule-hostname-input"
                />
              </View>

              <View style={styles.formGroup}>
                <View style={styles.labelRow}>
                  <AlignLeft size={16} color="#64748b" />
                  <Text style={styles.labelWithIcon}>Description</Text>
                </View>
                <TextInput
                  style={[styles.input, styles.textArea]}
                  placeholder="What is this session about?"
                  value={additional}
                  onChangeText={setAdditional}
                  placeholderTextColor="#94a3b8"
                  multiline
                  numberOfLines={3}
                  textAlignVertical="top"
                />
              </View>

              <View style={styles.formGroup}>
                <Text style={styles.label}>Link to Room <Text style={styles.asterisk}>*</Text></Text>
                <TouchableOpacity 
                  style={styles.selectBtn} 
                  activeOpacity={0.7}
                  onPress={() => setShowRoomSelect(!showRoomSelect)}
                  testID="schedule-room-select"
                >
                  <Text style={[styles.selectBtnText, !selectedRoom && {color: '#94a3b8'}]}>
                    {selectedRoom ? selectedRoom.name : 'Select an existing room...'}
                  </Text>
                  <ChevronDown size={20} color="#64748b" />
                </TouchableOpacity>

                {showRoomSelect && (
                  <View style={styles.dropdownList}>
                    {/* Search bar */}
                    <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: '#e2e8f0', backgroundColor: '#f8fafc' }}>
                      <Search size={16} color="#64748b" style={{ marginRight: 8 }} />
                      <TextInput
                        style={{ flex: 1, fontSize: 14, color: '#0f172a', paddingVertical: 6, paddingHorizontal: 4 }}
                        placeholder="Search rooms..."
                        value={roomSearch}
                        onChangeText={setRoomSearch}
                        placeholderTextColor="#94a3b8"
                        autoCapitalize="none"
                        autoCorrect={false}
                      />
                      {roomSearch.length > 0 && (
                        <TouchableOpacity onPress={() => setRoomSearch('')} style={{ padding: 4 }}>
                          <X size={14} color="#64748b" />
                        </TouchableOpacity>
                      )}
                    </View>

                    <ScrollView
                      nestedScrollEnabled={true}
                      style={{ maxHeight: 200 }}
                      showsVerticalScrollIndicator={true}
                      keyboardShouldPersistTaps="handled"
                    >
                      {filteredRooms.length === 0 ? (
                        <Text style={styles.dropdownEmpty}>
                          {rooms.length === 0 ? "No rooms found." : "No matching rooms found."}
                        </Text>
                      ) : (
                        filteredRooms.map(r => (
                          <TouchableOpacity 
                            key={r.id} 
                            style={[styles.dropdownItem, roomId === r.id && styles.dropdownItemActive]}
                            onPress={() => {
                              setRoomId(r.id);
                              setShowRoomSelect(false);
                              setRoomSearch('');
                            }}
                          >
                            <Text style={[styles.dropdownItemText, roomId === r.id && {color: '#207450', fontWeight: 'bold'}]}>
                              {r.name}
                            </Text>
                            {roomId === r.id && <Check size={16} color="#207450" />}
                          </TouchableOpacity>
                        ))
                      )}
                    </ScrollView>
                  </View>
                )}
              </View>
            </View>

            {/* Date & Time Section */}
            <View style={styles.sectionCard}>
              <View style={styles.sectionHeadingRow}>
                <Calendar size={18} color="#207450" />
                <Text style={[styles.sectionHeading, {borderBottomWidth: 0, marginBottom: 0, paddingBottom: 0}]}>Date & Time</Text>
              </View>
              <View style={styles.divider} />
              
              <View style={styles.dateTimeContainer}>
                <View style={{flex: 1}}>
                  <Text style={styles.subLabel}>DATE <Text style={styles.asterisk}>*</Text></Text>
                  <TouchableOpacity style={styles.dtBtn} onPress={() => setShowDatePicker(true)}>
                    <Text style={styles.dtBtnText}>{date.toLocaleDateString()}</Text>
                  </TouchableOpacity>
                </View>
                <View style={{width: 12}} />
                <View style={{flex: 1}}>
                  <Text style={styles.subLabel}>TIME <Text style={styles.asterisk}>*</Text></Text>
                  <TouchableOpacity style={styles.dtBtn} onPress={() => setShowTimePicker(true)}>
                    <Text style={styles.dtBtnText}>{date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <View style={styles.timezoneRow}>
                <Globe size={16} color="#64748b" />
                <Text style={styles.timezoneLabel}>Timezone <Text style={styles.asterisk}>*</Text></Text>
                <View style={styles.timezoneBox}>
                  <Text style={styles.timezoneText} numberOfLines={1}>{timezone}</Text>
                </View>
              </View>

              <View style={[styles.timezoneRow, { marginTop: 12, flexDirection: 'column', alignItems: 'flex-start', paddingVertical: 14 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 12 }}>
                  <Calendar size={16} color="#64748b" />
                  <Text style={styles.timezoneLabel}>Recurrence <Text style={styles.asterisk}>*</Text></Text>
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, width: '100%' }}>
                  {['once', 'daily', 'weekly', 'monthly'].map(r => (
                    <TouchableOpacity 
                      key={r}
                      onPress={() => setRecurrence(r)}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 8, 
                        backgroundColor: recurrence === r ? '#207450' : '#f1f5f9',
                        borderRadius: 8,
                        flexGrow: 1,
                        alignItems: 'center'
                      }}
                    >
                      <Text style={{ 
                        fontSize: 13, 
                        fontWeight: recurrence === r ? 'bold' : '500',
                        color: recurrence === r ? '#fff' : '#64748b',
                        textTransform: 'capitalize' 
                      }}>
                        {r}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>
            </View>

            {/* Invites & Access Section */}
            <View style={styles.sectionCard}>
              <View style={styles.sectionHeadingRow}>
                <Mail size={18} color="#207450" />
                <Text style={[styles.sectionHeading, {borderBottomWidth: 0, marginBottom: 0, paddingBottom: 0}]}>Invites & Access</Text>
              </View>
              <View style={styles.divider} />

              <View style={styles.formGroup}>
                <Text style={styles.label}>Invite Attendees</Text>
                
                <View style={styles.chipInputContainer}>
                  <View style={[styles.chipWrap, guests.length > 0 && { marginBottom: 12 }]}>
                    {guests.map((g, i) => (
                      <View key={i} style={styles.chip}>
                        <Text style={styles.chipText}>{g}</Text>
                        <TouchableOpacity onPress={() => removeGuest(g)} style={styles.chipClose}>
                          <X size={12} color="#207450" />
                        </TouchableOpacity>
                      </View>
                    ))}
                  </View>
                  <View style={styles.guestInputRow}>
                    <TextInput
                      style={styles.guestInput}
                      placeholder={guests.length === 0 ? "Type email..." : "Add another..."}
                      value={guestEmail}
                      onChangeText={setGuestEmail}
                      keyboardType="email-address"
                      autoCapitalize="none"
                      placeholderTextColor="#94a3b8"
                      onSubmitEditing={addGuest}
                    />
                    <TouchableOpacity style={styles.addGuestBtn} onPress={addGuest}>
                      <Text style={styles.addGuestBtnText}>Add</Text>
                    </TouchableOpacity>
                  </View>
                </View>
                <Text style={styles.helpText}>Invited users will receive a calendar invite with the join link.</Text>
              </View>
            </View>

            {/* Action Footer inside scroll so it rises above keyboard */}
            <View style={[styles.modalFooter, { paddingBottom: Math.max(insets.bottom, 20) }]}>
              <TouchableOpacity 
                style={styles.cancelBtn} 
                onPress={() => {
                  setModalVisible(false);
                  resetForm();
                }}
              >
                <Text style={styles.cancelBtnText}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity 
                style={[styles.submitBtn, isSubmitting && styles.submitBtnDisabled]}
                onPress={handleSchedule}
                disabled={isSubmitting}
                testID="schedule-submit-btn"
              >
                <Text style={styles.submitBtnText}>
                  {isSubmitting ? 'Scheduling...' : 'Schedule Session'}
                </Text>
              </TouchableOpacity>
            </View>
            <View style={{height: 24}} />
          </KeyboardAwareScrollView>
        </View>

        {showDatePicker && (
          <DateTimePicker
            value={date}
            mode="date"
            display="default"
            minimumDate={new Date()}
            onChange={(e, selected) => {
              setShowDatePicker(false);
              if (selected) setDate(selected);
            }}
          />
        )}

        {showTimePicker && (
          <DateTimePicker
            value={date}
            mode="time"
            display="default"
            onChange={(e, selected) => {
              setShowTimePicker(false);
              if (selected) setDate(selected);
            }}
          />
        )}
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#f8fafc' },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 24, paddingBottom: 16 },
  title: { fontSize: 28, fontWeight: 'bold', color: '#0f172a' },
  subtitle: { fontSize: 16, color: '#64748b', marginTop: 4 },
  fab: { width: 50, height: 50, borderRadius: 25, backgroundColor: '#207450', justifyContent: 'center', alignItems: 'center', shadowColor: '#207450', shadowOpacity: 0.3, shadowRadius: 8, elevation: 4 },
  
  list: { padding: 16, paddingBottom: 140 },
  card: { backgroundColor: '#ffffff', borderRadius: 16, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: '#f1f5f9', shadowColor: '#000', shadowOpacity: 0.03, shadowRadius: 10, elevation: 1 },
  cardHeader: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 16 },
  dateBadge: { backgroundColor: 'rgba(32, 116, 80, 0.08)', borderRadius: 12, paddingVertical: 8, paddingHorizontal: 12, alignItems: 'center', marginRight: 16 },
  dateDay: { color: '#207450', fontSize: 20, fontWeight: 'bold' },
  dateMonth: { color: '#10b981', fontSize: 12, fontWeight: '600', textTransform: 'uppercase' },
  cardTitle: { color: '#0f172a', fontSize: 18, fontWeight: 'bold', marginBottom: 4 },
  cardSubtitle: { color: '#64748b', fontSize: 14, marginTop: 2 },
  cardFooter: { flexDirection: 'row', alignItems: 'center', gap: 12, borderTopWidth: 1, borderTopColor: '#f1f5f9', paddingTop: 16 },
  timeRow: { flexDirection: 'row', alignItems: 'center' },
  timeText: { color: '#475569', fontWeight: '600', fontSize: 13, marginLeft: 6 },
  
  actionBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingVertical: 12, borderRadius: 12, flex: 1 },
  cancelActionBtn: { backgroundColor: '#fff', borderWidth: 1, borderColor: '#e2e8f0' },
  cancelActionText: { color: '#64748b', fontWeight: '700', fontSize: 15 },
  joinActionBtn: { backgroundColor: '#207450' },
  joinActionText: { color: 'white', fontWeight: '700', fontSize: 15, marginLeft: 8 },
  
  emptyState: { alignItems: 'center', justifyContent: 'center', marginTop: 80 },
  emptyTitle: { color: '#334155', fontSize: 20, fontWeight: 'bold', marginTop: 16, marginBottom: 8 },
  emptySubtitle: { color: '#64748b', textAlign: 'center', paddingHorizontal: 40 },
  
  modalContainer: { flex: 1, backgroundColor: '#f8fafc' },
  modalHeaderTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 24, paddingBottom: 16, backgroundColor: '#fff', borderBottomWidth: 1, borderBottomColor: '#f1f5f9' },
  modalTitle: { fontSize: 24, fontWeight: '900', color: '#0f172a', letterSpacing: -0.5 },
  modalSubtitle: { fontSize: 14, color: '#64748b', marginTop: 4 },
  closeBtn: { padding: 8, backgroundColor: '#f1f5f9', borderRadius: 12 },
  
  modalScrollContent: { padding: 20 },
  
  modeContainer: { flexDirection: 'row', gap: 12, marginBottom: 24 },
  modeBtn: { flex: 1, backgroundColor: '#fff', borderRadius: 16, padding: 16, alignItems: 'center', borderWidth: 2, borderColor: '#f1f5f9', position: 'relative' },
  modeBtnActive: { borderColor: '#207450', backgroundColor: 'rgba(32, 116, 80, 0.04)' },
  modeBtnActiveWebinar: { borderColor: '#0284c7', backgroundColor: 'rgba(2, 132, 199, 0.04)' },
  modeIconBox: { width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  modeTitle: { fontSize: 16, fontWeight: 'bold', color: '#0f172a', marginBottom: 4 },
  modeDesc: { fontSize: 12, color: '#64748b', textAlign: 'center' },
  modeCheck: { position: 'absolute', top: 12, right: 12 },

  sectionCard: { backgroundColor: '#fff', borderRadius: 16, padding: 20, marginBottom: 20, borderWidth: 1, borderColor: '#f1f5f9' },
  sectionHeading: { fontSize: 18, fontWeight: 'bold', color: '#0f172a', borderBottomWidth: 1, borderBottomColor: '#f1f5f9', paddingBottom: 12, marginBottom: 16 },
  sectionHeadingRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  divider: { height: 1, backgroundColor: '#f1f5f9', marginVertical: 16 },

  formGroup: { marginBottom: 20 },
  label: { fontSize: 14, fontWeight: '600', color: '#334155', marginBottom: 8 },
  labelRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  labelWithIcon: { fontSize: 14, fontWeight: '600', color: '#334155' },
  asterisk: { color: '#ef4444' },
  subLabel: { fontSize: 12, fontWeight: 'bold', color: '#94a3b8', letterSpacing: 0.5, marginBottom: 8 },

  input: { backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, paddingHorizontal: 16, height: 50, fontSize: 15, color: '#0f172a' },
  textArea: { height: 100, paddingTop: 16, paddingBottom: 16 },
  
  selectBtn: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, paddingHorizontal: 16, height: 50 },
  selectBtnText: { fontSize: 15, color: '#0f172a' },
  dropdownList: { marginTop: 8, backgroundColor: '#fff', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, overflow: 'hidden' },
  dropdownItem: { padding: 14, borderBottomWidth: 1, borderBottomColor: '#f1f5f9', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  dropdownItemActive: { backgroundColor: 'rgba(32, 116, 80, 0.05)' },
  dropdownItemText: { fontSize: 15, color: '#334155' },
  dropdownEmpty: { padding: 16, color: '#94a3b8', textAlign: 'center', fontStyle: 'italic' },

  dateTimeContainer: { flexDirection: 'row', marginBottom: 20 },
  dtBtn: { backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, height: 54, justifyContent: 'center', alignItems: 'center' },
  dtBtnText: { fontSize: 16, fontWeight: 'bold', color: '#0f172a' },

  timezoneRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#f8fafc', padding: 12, borderRadius: 12, borderWidth: 1, borderColor: '#e2e8f0' },
  timezoneLabel: { fontSize: 14, fontWeight: '600', color: '#334155', marginLeft: 8, marginRight: 12 },
  timezoneBox: { flex: 1, alignItems: 'flex-end' },
  timezoneText: { fontSize: 14, color: '#64748b', fontWeight: '500' },

  chipInputContainer: { backgroundColor: '#f8fafc', borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, padding: 12 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(32, 116, 80, 0.1)', paddingVertical: 6, paddingHorizontal: 10, borderRadius: 8 },
  chipText: { fontSize: 13, color: '#207450', fontWeight: '600', marginRight: 6 },
  chipClose: { padding: 2, backgroundColor: 'rgba(32, 116, 80, 0.1)', borderRadius: 10 },
  guestInputRow: { flexDirection: 'row', alignItems: 'center' },
  guestInput: { flex: 1, fontSize: 15, color: '#0f172a', padding: 0, height: 24 },
  addGuestBtn: { backgroundColor: '#e2e8f0', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 6 },
  addGuestBtnText: { fontSize: 13, fontWeight: 'bold', color: '#475569' },
  helpText: { fontSize: 12, color: '#94a3b8', marginTop: 8 },

  modalFooter: { flexDirection: 'row', padding: 20, backgroundColor: '#fff', borderTopWidth: 1, borderTopColor: '#f1f5f9', gap: 12 },
  cancelBtn: { flex: 1, height: 54, borderRadius: 14, borderWidth: 1, borderColor: '#e2e8f0', justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff' },
  cancelBtnText: { fontSize: 16, fontWeight: 'bold', color: '#475569' },
  submitBtn: { flex: 1.5, height: 54, borderRadius: 14, justifyContent: 'center', alignItems: 'center', backgroundColor: '#207450', shadowColor: '#207450', shadowOffset: {width: 0, height: 4}, shadowOpacity: 0.2, shadowRadius: 8, elevation: 4 },
  submitBtnDisabled: { opacity: 0.7 },
  submitBtnText: { color: '#ffffff', fontSize: 16, fontWeight: 'bold' }
});
