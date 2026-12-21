package com.konn3ct.sdk

import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultReactActivityDelegate

/**
 * Konn3ctSDKActivity - Native Android Activity wrapper for embedding Konn3ct React Native Engine into Android apps (.aar).
 */
class Konn3ctSDKActivity : ReactActivity() {

    override fun getMainComponentName(): String = "konn3ct-mobile"

    override fun createReactActivityDelegate(): ReactActivityDelegate {
        return DefaultReactActivityDelegate(this, mainComponentName, false)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(null)
    }

    companion object {
        const val EXTRA_ROOM_ID = "roomId"
        const val EXTRA_MEETING_TOKEN = "meetingToken"
        const val EXTRA_SIGNAL_URL = "signalUrl"

        /**
         * Launch Konn3ct meeting activity from native Android apps.
         */
        @JvmStatic
        fun launch(
            context: Context,
            roomId: String,
            meetingToken: String,
            signalUrl: String? = null
        ) {
            val intent = Intent(context, Konn3ctSDKActivity::class.java).apply {
                putExtra(EXTRA_ROOM_ID, roomId)
                putExtra(EXTRA_MEETING_TOKEN, meetingToken)
                if (signalUrl != null) {
                    putExtra(EXTRA_SIGNAL_URL, signalUrl)
                }
            }
            context.startActivity(intent)
        }
    }
}
