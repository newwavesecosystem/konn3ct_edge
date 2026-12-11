/**
 * Expo Config Plugin: withMeetingService
 *
 * Generates native Kotlin files for the meeting foreground service,
 * registers the service in AndroidManifest.xml with appropriate
 * permissions and foreground service types, and registers the native
 * package in MainApplication.
 *
 * Features:
 * - Google Meet–style ongoing call notification (`Notification.CallStyle.forOngoingCall` on Android 12+
 *   with a red "Leave" button, "Mute/Unmute" button, and live call duration chronometer)
 * - Clicking the notification returns directly to the active meeting (`MainActivity`)
 * - Auto-dismisses immediately when the user leaves, when the meeting ends, or when the task is removed
 */
const { withAndroidManifest, withDangerousMod, withMainApplication } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const MEETING_SERVICE_CODE = `package com.onegov.govmeeting.meeting

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Person
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.drawable.Icon
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.text.SpannableString
import android.text.style.ForegroundColorSpan
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.onegov.govmeeting.MainActivity
import com.onegov.govmeeting.R
import com.onegov.govmeeting.pip.PipActionsReceiver
import com.onegov.govmeeting.pip.PipModule

class KonnMeetingForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "konn3ct_ongoing_meeting_channel"
        const val NOTIFICATION_ID = 9001
        const val ACTION_STOP_MEETING = "com.onegov.govmeeting.ACTION_STOP_MEETING"
        const val ACTION_UPDATE_MUTE = "com.onegov.govmeeting.ACTION_UPDATE_MUTE"

        @Volatile var instance: KonnMeetingForegroundService? = null
        @Volatile var currentTitle: String = "Konn3ct Meeting"
        @Volatile var currentServiceType: Int = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        @Volatile var meetingStartedAtMs: Long = 0L

        fun stopNow(context: Context) {
            try {
                instance?.let { svc ->
                    svc.releaseKeepAliveLocks()
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                        svc.stopForeground(STOP_FOREGROUND_REMOVE)
                    } else {
                        @Suppress("DEPRECATION")
                        svc.stopForeground(true)
                    }
                    svc.stopSelf()
                }
            } catch (_: Exception) {}
            instance = null
            meetingStartedAtMs = 0L

            try {
                context.stopService(Intent(context, KonnMeetingForegroundService::class.java))
            } catch (_: Exception) {}

            try {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
                manager?.cancel(NOTIFICATION_ID)
            } catch (_: Exception) {}
        }
    }

    private var wakeLock: PowerManager.WakeLock? = null
    private var wifiLock: WifiManager.WifiLock? = null

    private fun acquireKeepAliveLocks() {
        try {
            if (wakeLock == null) {
                val pm = applicationContext.getSystemService(Context.POWER_SERVICE) as? PowerManager
                wakeLock = pm?.newWakeLock(
                    PowerManager.PARTIAL_WAKE_LOCK,
                    "Konn3ct:MeetingWakeLock"
                )?.apply {
                    setReferenceCounted(false)
                }
            }
            if (wakeLock?.isHeld == false) {
                // Hold up to 4 hours per meeting session to prevent Doze/CPU sleep during screen share
                wakeLock?.acquire(4 * 60 * 60 * 1000L)
            }
        } catch (_: Exception) {}

        try {
            if (wifiLock == null) {
                val wm = applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                val lockMode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    WifiManager.WIFI_MODE_FULL_LOW_LATENCY
                } else {
                    @Suppress("DEPRECATION")
                    WifiManager.WIFI_MODE_FULL_HIGH_PERF
                }
                wifiLock = wm?.createWifiLock(lockMode, "Konn3ct:MeetingWifiLock")?.apply {
                    setReferenceCounted(false)
                }
            }
            if (wifiLock?.isHeld == false) {
                wifiLock?.acquire()
            }
        } catch (_: Exception) {}
    }

    fun releaseKeepAliveLocks() {
        try {
            if (wakeLock?.isHeld == true) {
                wakeLock?.release()
            }
        } catch (_: Exception) {}
        wakeLock = null

        try {
            if (wifiLock?.isHeld == true) {
                wifiLock?.release()
            }
        } catch (_: Exception) {}
        wifiLock = null
    }

    private fun resolveValidServiceType(rawFlags: Int): Int {
        var resolved = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val hasMicPerm = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.RECORD_AUDIO
            ) == PackageManager.PERMISSION_GRANTED
            // Always include MICROPHONE foreground service type when RECORD_AUDIO permission is granted
            // so Android 11-14 never silences AudioRecord when the user switches to another app (e.g. PDF viewer)
            if (hasMicPerm) {
                resolved = resolved or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
            }
            val wantsCamera = (rawFlags and ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA) != 0
            val hasCameraPerm = ContextCompat.checkSelfPermission(
                this,
                Manifest.permission.CAMERA
            ) == PackageManager.PERMISSION_GRANTED
            if (wantsCamera && hasCameraPerm) {
                resolved = resolved or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA
            }
        }
        return resolved
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        instance = this

        if (intent?.action == ACTION_STOP_MEETING) {
            // User tapped the Red "Leave" button on the notification
            stopNow(this)
            PipModule.staticReactContext?.let { reactContext ->
                try {
                    val params = Arguments.createMap()
                    params.putString("action", "leave_immediate")
                    reactContext.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                        .emit("KonnPipAction", params)
                } catch (_: Exception) {}
            }
            return START_NOT_STICKY
        }

        if (intent?.hasExtra("title") == true) {
            currentTitle = intent.getStringExtra("title") ?: currentTitle
        }
        val requestedType = if (intent?.hasExtra("serviceType") == true) {
            intent.getIntExtra(
                "serviceType",
                ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
            )
        } else {
            currentServiceType
        }
        currentServiceType = resolveValidServiceType(requestedType)
        if (meetingStartedAtMs == 0L) {
            meetingStartedAtMs = System.currentTimeMillis()
        }

        acquireKeepAliveLocks()

        val isMuted = PipModule.isMuted
        val notification = buildMeetingNotification(currentTitle, isMuted)

        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                startForeground(NOTIFICATION_ID, notification, currentServiceType)
            } else {
                startForeground(NOTIFICATION_ID, notification)
            }
        } catch (_: Exception) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    startForeground(
                        NOTIFICATION_ID,
                        notification,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
                    )
                } else {
                    startForeground(NOTIFICATION_ID, notification)
                }
            } catch (_: Exception) {}
        }

        return START_STICKY
    }

    fun refreshNotification(isMuted: Boolean) {
        try {
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
            manager.notify(NOTIFICATION_ID, buildMeetingNotification(currentTitle, isMuted))
        } catch (_: Exception) {}
    }

    private fun buildMeetingNotification(title: String, isMuted: Boolean): Notification {
        // 1. Content intent: tapping the notification opens/returns to MainActivity (active meeting)
        val openAppIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or
                    Intent.FLAG_ACTIVITY_SINGLE_TOP or
                    Intent.FLAG_ACTIVITY_CLEAR_TOP or
                    Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
        }
        val openAppPendingIntent = PendingIntent.getActivity(
            this,
            9002,
            openAppIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        // 2. Mute / Unmute toggle intent
        val muteIntent = Intent(this, PipActionsReceiver::class.java).apply {
            action = PipActionsReceiver.ACTION_TOGGLE_MUTE
        }
        val mutePendingIntent = PendingIntent.getBroadcast(
            this,
            if (isMuted) 9004 else 9003,
            muteIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )
        val muteIconRes = if (isMuted) R.drawable.ic_pip_mic_off else R.drawable.ic_pip_mic_on
        val muteLabel = if (isMuted) "Unmute" else "Mute"

        // 3. Red "Leave" button intent
        val leaveIntent = Intent(this, KonnMeetingForegroundService::class.java).apply {
            action = ACTION_STOP_MEETING
        }
        val leavePendingIntent = PendingIntent.getService(
            this,
            9005,
            leaveIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        val subtitle = if (isMuted) {
            "Mic muted • Tap to return to meeting"
        } else {
            "Active meeting • Tap to return to meeting"
        }

        val appLabel = try {
            applicationInfo.loadLabel(packageManager).toString().ifBlank { "Meeting" }
        } catch (_: Exception) {
            "Meeting"
        }

        // Android 12+ (API 31+): Use native Google Meet CallStyle with pill-shaped Red Leave button
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            try {
                val caller = Person.Builder()
                    .setName(title)
                    .setImportant(true)
                    .build()

                val callStyle = Notification.CallStyle.forOngoingCall(caller, leavePendingIntent)
                val muteAction = Notification.Action.Builder(
                    Icon.createWithResource(this, muteIconRes),
                    muteLabel,
                    mutePendingIntent
                ).build()

                return Notification.Builder(this, CHANNEL_ID)
                    .setSmallIcon(R.drawable.ic_pip_mic_on)
                    .setContentTitle(title)
                    .setContentText(subtitle)
                    .setSubText("$appLabel Live")
                    .setContentIntent(openAppPendingIntent)
                    .setStyle(callStyle)
                    .addAction(muteAction)
                    .setUsesChronometer(true)
                    .setWhen(if (meetingStartedAtMs > 0L) meetingStartedAtMs else System.currentTimeMillis())
                    .setShowWhen(true)
                    .setOngoing(true)
                    .setCategory(Notification.CATEGORY_CALL)
                    .setVisibility(Notification.VISIBILITY_PUBLIC)
                    .setColor(Color.parseColor("#10B981"))
                    .build()
            } catch (_: Exception) {
                // Fallback to NotificationCompat below if device OEM blocks CallStyle
            }
        }

        // Fallback (Android 8 - 11): Rich NotificationCompat with red-colored "Leave" action button
        val redLeaveText = SpannableString("Leave").apply {
            setSpan(ForegroundColorSpan(Color.parseColor("#EF4444")), 0, length, 0)
        }

        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_pip_mic_on)
            .setContentTitle(title)
            .setContentText(subtitle)
            .setSubText("$appLabel Live")
            .setContentIntent(openAppPendingIntent)
            .setUsesChronometer(true)
            .setWhen(if (meetingStartedAtMs > 0L) meetingStartedAtMs else System.currentTimeMillis())
            .setShowWhen(true)
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setColor(Color.parseColor("#10B981"))
            .setColorized(true)
            .addAction(muteIconRes, muteLabel, mutePendingIntent)
            .addAction(R.drawable.ic_pip_leave, redLeaveText, leavePendingIntent)
            .build()
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onTaskRemoved(rootIntent: Intent?) {
        stopNow(this)
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        releaseKeepAliveLocks()
        instance = null
        meetingStartedAtMs = 0L
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
                stopForeground(STOP_FOREGROUND_REMOVE)
            } else {
                @Suppress("DEPRECATION")
                stopForeground(true)
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
            manager?.cancel(NOTIFICATION_ID)
        } catch (_: Exception) {}
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(
                CHANNEL_ID,
                "Ongoing Meetings",
                NotificationManager.IMPORTANCE_DEFAULT
            ).apply {
                description = "Active Konn3ct meeting controls"
                setSound(null, null)
                enableVibration(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            }
            val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            manager.createNotificationChannel(channel)
        }
    }
}
`;

const MEETING_MODULE_CODE = `package com.onegov.govmeeting.meeting

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule

class KonnMeetingServiceModule(private val reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

    @Volatile private var desiredAudioRoute: String = "auto"
    @Volatile private var isMeetingActive: Boolean = false
    @Volatile private var wasInExternalCall: Boolean = false
    private var modeChangedListener: AudioManager.OnModeChangedListener? = null
    private var audioFocusRequest: AudioFocusRequest? = null
    private var audioFocusListener: AudioManager.OnAudioFocusChangeListener? = null
    private var audioDeviceCallback: AudioDeviceCallback? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private val heartbeatIntervalMs = 8000L
    private val heartbeatRunnable = object : Runnable {
        override fun run() {
            if (!isMeetingActive) return
            emitMeetingHeartbeat()
            mainHandler.postDelayed(this, heartbeatIntervalMs)
        }
    }

    override fun getName(): String = "KonnMeetingService"

    @ReactMethod
    fun start(title: String, serviceTypeFlags: Int) {
        isMeetingActive = true
        registerAudioModeWatchdog()
        registerAudioFocusWatchdog()
        registerAudioDeviceWatchdog()
        startNativeHeartbeat()
        val intent = Intent(reactContext, KonnMeetingForegroundService::class.java).apply {
            putExtra("title", title)
            putExtra("serviceType", serviceTypeFlags)
        }
        ContextCompat.startForegroundService(reactContext, intent)
    }

    @ReactMethod
    fun updateMuteState(isMuted: Boolean) {
        KonnMeetingForegroundService.instance?.refreshNotification(isMuted)
    }

    @ReactMethod
    fun enforceAudioRoute(mode: String) {
        desiredAudioRoute = mode
        applyAudioRouteInternal(mode)
    }

    @ReactMethod
    fun stop() {
        isMeetingActive = false
        wasInExternalCall = false
        stopNativeHeartbeat()
        unregisterAudioModeWatchdog()
        unregisterAudioFocusWatchdog()
        unregisterAudioDeviceWatchdog()
        KonnMeetingForegroundService.stopNow(reactContext)
    }

    private fun startNativeHeartbeat() {
        mainHandler.removeCallbacks(heartbeatRunnable)
        mainHandler.postDelayed(heartbeatRunnable, heartbeatIntervalMs)
    }

    private fun stopNativeHeartbeat() {
        mainHandler.removeCallbacks(heartbeatRunnable)
    }

    private fun emitMeetingHeartbeat() {
        try {
            if (reactContext.hasActiveCatalystInstance()) {
                val params = Arguments.createMap().apply {
                    putDouble("timestamp", System.currentTimeMillis().toDouble())
                }
                reactContext
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("KonnMeetingHeartbeat", params)
            }
        } catch (_: Exception) {}
    }

    @ReactMethod(isBlockingSynchronousMethod = true)
    fun isAvailable(): Boolean = true

    private fun stopLegacyBluetoothSco(audioManager: AudioManager) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) {
            try {
                @Suppress("DEPRECATION")
                if (audioManager.isBluetoothScoOn) {
                    audioManager.isBluetoothScoOn = false
                    audioManager.stopBluetoothSco()
                }
            } catch (_: Exception) {}
        }
    }

    private fun routeToSpeaker(audioManager: AudioManager) {
        stopLegacyBluetoothSco(audioManager)
        @Suppress("DEPRECATION")
        audioManager.isSpeakerphoneOn = true
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            val speaker = audioManager.availableCommunicationDevices.firstOrNull {
                it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
            }
            if (speaker != null) {
                audioManager.setCommunicationDevice(speaker)
            }
        }
    }

    private fun applyAudioRouteInternal(mode: String) {
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            if (audioManager.mode == AudioManager.MODE_IN_CALL || audioManager.mode == AudioManager.MODE_RINGTONE) {
                wasInExternalCall = true
                return
            }

            audioManager.mode = AudioManager.MODE_IN_COMMUNICATION

            when (mode) {
                "speaker" -> {
                    routeToSpeaker(audioManager)
                }
                "earpiece" -> {
                    stopLegacyBluetoothSco(audioManager)
                    @Suppress("DEPRECATION")
                    audioManager.isSpeakerphoneOn = false
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        val earpiece = audioManager.availableCommunicationDevices.firstOrNull {
                            it.type == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
                        }
                        if (earpiece != null) {
                            audioManager.setCommunicationDevice(earpiece)
                        }
                    }
                }
                "bluetooth" -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        val bt = audioManager.availableCommunicationDevices.firstOrNull {
                            it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                            it.type == AudioDeviceInfo.TYPE_BLE_SPEAKER
                        }
                        if (bt != null) {
                            @Suppress("DEPRECATION")
                            audioManager.isSpeakerphoneOn = false
                            audioManager.setCommunicationDevice(bt)
                        } else {
                            // Never strand user on silent earpiece if BT headset is disconnected/unauthorized
                            routeToSpeaker(audioManager)
                        }
                    } else {
                        @Suppress("DEPRECATION")
                        if (audioManager.isBluetoothScoAvailableOffCall) {
                            audioManager.isSpeakerphoneOn = false
                            audioManager.startBluetoothSco()
                            audioManager.isBluetoothScoOn = true
                        } else {
                            routeToSpeaker(audioManager)
                        }
                    }
                }
                else -> {
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                        val externalDevice = audioManager.availableCommunicationDevices.firstOrNull {
                            it.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                            it.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                            it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                            it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                            it.type == AudioDeviceInfo.TYPE_USB_HEADSET
                        }
                        if (externalDevice != null) {
                            @Suppress("DEPRECATION")
                            audioManager.isSpeakerphoneOn = false
                            audioManager.setCommunicationDevice(externalDevice)
                        } else {
                            routeToSpeaker(audioManager)
                        }
                    } else {
                        @Suppress("DEPRECATION")
                        val hasBt = audioManager.isBluetoothScoAvailableOffCall &&
                            (audioManager.isBluetoothA2dpOn || audioManager.isBluetoothScoOn)
                        @Suppress("DEPRECATION")
                        val hasWired = audioManager.isWiredHeadsetOn
                        if (hasBt) {
                            @Suppress("DEPRECATION")
                            audioManager.isSpeakerphoneOn = false
                            @Suppress("DEPRECATION")
                            audioManager.startBluetoothSco()
                            @Suppress("DEPRECATION")
                            audioManager.isBluetoothScoOn = true
                        } else if (hasWired) {
                            stopLegacyBluetoothSco(audioManager)
                            @Suppress("DEPRECATION")
                            audioManager.isSpeakerphoneOn = false
                        } else {
                            routeToSpeaker(audioManager)
                        }
                    }
                }
            }
        } catch (_: Exception) {}
    }

    private fun registerAudioFocusWatchdog() {
        if (audioFocusListener != null) return
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val listener = AudioManager.OnAudioFocusChangeListener { focusChange ->
                if (!isMeetingActive) return@OnAudioFocusChangeListener
                when (focusChange) {
                    AudioManager.AUDIOFOCUS_LOSS,
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT,
                    AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK -> {
                        wasInExternalCall = true
                        emitAudioModeEvent(audioManager.mode, "call_active")
                    }
                    AudioManager.AUDIOFOCUS_GAIN -> {
                        if (wasInExternalCall) {
                            wasInExternalCall = false
                            mainHandler.postDelayed({
                                if (isMeetingActive) {
                                    applyAudioRouteInternal(desiredAudioRoute)
                                    emitAudioModeEvent(audioManager.mode, "call_ended")
                                }
                            }, 250L)
                        }
                    }
                }
            }
            audioFocusListener = listener
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val attrs = AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                    .build()
                val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(attrs)
                    .setOnAudioFocusChangeListener(listener, mainHandler)
                    .build()
                audioFocusRequest = req
                audioManager.requestAudioFocus(req)
            } else {
                @Suppress("DEPRECATION")
                audioManager.requestAudioFocus(
                    listener,
                    AudioManager.STREAM_VOICE_CALL,
                    AudioManager.AUDIOFOCUS_GAIN_TRANSIENT
                )
            }
        } catch (_: Exception) {}
    }

    private fun unregisterAudioFocusWatchdog() {
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                audioFocusRequest?.let { audioManager?.abandonAudioFocusRequest(it) }
            } else {
                @Suppress("DEPRECATION")
                audioFocusListener?.let { audioManager?.abandonAudioFocus(it) }
            }
        } catch (_: Exception) {}
        audioFocusRequest = null
        audioFocusListener = null
    }

    private fun isExternalHeadsetDevice(device: AudioDeviceInfo): Boolean {
        val t = device.type
        return t == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
            t == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
            t == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
            t == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
            t == AudioDeviceInfo.TYPE_USB_HEADSET ||
            (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
                (t == AudioDeviceInfo.TYPE_BLE_HEADSET || t == AudioDeviceInfo.TYPE_BLE_SPEAKER))
    }

    private fun registerAudioDeviceWatchdog() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M || audioDeviceCallback != null) return
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val callback = object : AudioDeviceCallback() {
                override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
                    if (!isMeetingActive || addedDevices == null) return
                    if (addedDevices.any { isExternalHeadsetDevice(it) }) {
                        mainHandler.postDelayed({
                            if (isMeetingActive) {
                                applyAudioRouteInternal(desiredAudioRoute)
                                emitAudioRouteEvent("added")
                            }
                        }, 200L)
                    }
                }

                override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
                    if (!isMeetingActive || removedDevices == null) return
                    if (removedDevices.any { isExternalHeadsetDevice(it) }) {
                        mainHandler.postDelayed({
                            if (isMeetingActive) {
                                applyAudioRouteInternal(desiredAudioRoute)
                                emitAudioRouteEvent("removed")
                            }
                        }, 200L)
                    }
                }
            }
            audioManager.registerAudioDeviceCallback(callback, mainHandler)
            audioDeviceCallback = callback
        } catch (_: Exception) {}
    }

    private fun unregisterAudioDeviceWatchdog() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            audioDeviceCallback?.let { audioManager?.unregisterAudioDeviceCallback(it) }
        } catch (_: Exception) {}
        audioDeviceCallback = null
    }

    private fun emitAudioRouteEvent(action: String) {
        try {
            if (reactContext.hasActiveCatalystInstance()) {
                val params = Arguments.createMap().apply {
                    putString("action", action)
                    putString("desiredRoute", desiredAudioRoute)
                }
                reactContext
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("KonnAudioRouteChanged", params)
            }
        } catch (_: Exception) {}
    }

    private fun registerAudioModeWatchdog() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || modeChangedListener != null) return
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            val listener = AudioManager.OnModeChangedListener { newMode ->
                if (!isMeetingActive) return@OnModeChangedListener
                if (newMode == AudioManager.MODE_IN_CALL || newMode == AudioManager.MODE_RINGTONE) {
                    wasInExternalCall = true
                    emitAudioModeEvent(newMode, "call_active")
                } else if (newMode == AudioManager.MODE_NORMAL || (wasInExternalCall && newMode == AudioManager.MODE_IN_COMMUNICATION)) {
                    wasInExternalCall = false
                    mainHandler.postDelayed({
                        if (isMeetingActive) {
                            applyAudioRouteInternal(desiredAudioRoute)
                            emitAudioModeEvent(newMode, "call_ended")
                        }
                    }, 250L)
                }
            }
            audioManager.addOnModeChangedListener(reactContext.mainExecutor, listener)
            modeChangedListener = listener
        } catch (_: Exception) {}
    }

    private fun unregisterAudioModeWatchdog() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
        try {
            val audioManager = reactContext.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            modeChangedListener?.let { listener ->
                audioManager?.removeOnModeChangedListener(listener)
            }
        } catch (_: Exception) {}
        modeChangedListener = null
    }

    private fun emitAudioModeEvent(mode: Int, state: String) {
        try {
            if (reactContext.hasActiveCatalystInstance()) {
                val params = Arguments.createMap().apply {
                    putInt("mode", mode)
                    putString("state", state)
                    putString("desiredRoute", desiredAudioRoute)
                }
                reactContext
                    .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                    .emit("KonnAudioModeChanged", params)
            }
        } catch (_: Exception) {}
    }
}
`;

const MEETING_PACKAGE_CODE = `package com.onegov.govmeeting.meeting

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class KonnMeetingServicePackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> {
        return listOf(KonnMeetingServiceModule(reactContext))
    }

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> {
        return emptyList()
    }
}
`;

function addMeetingServiceSupport(androidManifest) {
  const manifest = androidManifest.manifest;

  // ── 1. Add foreground-service permissions ──────────────────────────────
  if (!manifest['uses-permission']) {
    manifest['uses-permission'] = [];
  }

  const permissions = manifest['uses-permission'];
  const requiredPermissions = [
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
    'android.permission.FOREGROUND_SERVICE_MICROPHONE',
    'android.permission.FOREGROUND_SERVICE_CAMERA',
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.WAKE_LOCK',
    'android.permission.ACCESS_WIFI_STATE',
    'android.permission.BLUETOOTH_CONNECT',
  ];

  for (const perm of requiredPermissions) {
    const exists = permissions.some(
      (p) => p.$?.['android:name'] === perm
    );
    if (!exists) {
      permissions.push({ $: { 'android:name': perm } });
    }
  }

  // Legacy Bluetooth permission for Android 11 and below (API <= 30)
  const hasLegacyBt = permissions.some(
    (p) => p.$?.['android:name'] === 'android.permission.BLUETOOTH'
  );
  if (!hasLegacyBt) {
    permissions.push({
      $: {
        'android:name': 'android.permission.BLUETOOTH',
        'android:maxSdkVersion': '30',
      },
    });
  }

  // ── 2. Register KonnMeetingForegroundService inside <application> ──────
  const app = manifest.application[0];
  if (!app.service) {
    app.service = [];
  }

  const serviceName = '.meeting.KonnMeetingForegroundService';
  const serviceExists = app.service.some(
    (s) => s.$?.['android:name'] === serviceName
  );

  if (!serviceExists) {
    app.service.push({
      $: {
        'android:name': serviceName,
        'android:foregroundServiceType': 'mediaPlayback|microphone|camera',
        'android:exported': 'false',
        'android:stopWithTask': 'true',
      },
    });
  } else {
    const svc = app.service.find((s) => s.$?.['android:name'] === serviceName);
    if (svc && svc.$) {
      svc.$['android:stopWithTask'] = 'true';
    }
  }

  return androidManifest;
}

const withMeetingServiceKotlinFiles = (config) => {
  return withDangerousMod(config, [
    'android',
    async (config) => {
      const pkg = config.android?.package || 'com.konn3ct';
      const pkgPath = pkg.replace(/\./g, '/');
      const dir = path.join(config.modRequest.platformProjectRoot, `app/src/main/java/${pkgPath}/meeting`);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'KonnMeetingForegroundService.kt'), MEETING_SERVICE_CODE.replace(/com\.onegov\.govmeeting/g, pkg));
      fs.writeFileSync(path.join(dir, 'KonnMeetingServiceModule.kt'), MEETING_MODULE_CODE.replace(/com\.onegov\.govmeeting/g, pkg));
      fs.writeFileSync(path.join(dir, 'KonnMeetingServicePackage.kt'), MEETING_PACKAGE_CODE.replace(/com\.onegov\.govmeeting/g, pkg));

      return config;
    },
  ]);
};

const withMeetingServiceMainApplication = (config) => {
  return withMainApplication(config, (config) => {
    let content = config.modResults.contents;
    const pkg = config.android?.package || 'com.konn3ct';
    if (!content.includes('KonnMeetingServicePackage()')) {
      content = content.replace(
        'PackageList(this).packages.apply {',
        `PackageList(this).packages.apply {\n          add(${pkg}.meeting.KonnMeetingServicePackage())`
      );
    }
    config.modResults.contents = content;
    return config;
  });
};

const withMeetingService = (config) => {
  config = withAndroidManifest(config, (config) => {
    config.modResults = addMeetingServiceSupport(config.modResults);
    return config;
  });
  config = withMeetingServiceKotlinFiles(config);
  config = withMeetingServiceMainApplication(config);
  return config;
};

module.exports = withMeetingService;
