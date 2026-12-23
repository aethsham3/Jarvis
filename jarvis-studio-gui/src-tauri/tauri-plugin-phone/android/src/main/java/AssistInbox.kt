package com.jarvis.phone

import android.app.Activity
import android.app.KeyguardManager
import android.app.role.RoleManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.PowerManager
import android.os.SystemClock
import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.annotation.RequiresApi

/**
 * The phone's assistant gesture (corner swipe, long-press Home or side key, whichever the
 * phone maps to it) with JARVIS set as the digital assistant app: open and start listening.
 * MainActivity hands every intent here for the same reason as [ShareInbox]: a press that
 * launches JARVIS arrives before PhonePlugin exists. JS takes it with `poll_assist`.
 *
 * A press also turns JARVIS into a see-through sheet over the app the user was in
 * ([setCompact]), the way the phone's own assistant pops up. It goes back to the full app
 * when it leaves the screen (MainActivity.onStop) or when JS asks (`assist_close`).
 */
object AssistInbox {
    /** Older presses are dropped: the mic must never open long after the button. */
    private const val FRESH_MS = 20_000L
    /** The app's background (tauri.android.conf.json backgroundColor), restored on leaving. */
    private const val OPAQUE = 0xFF04070D.toInt()
    private var pressedAt = 0L

    /** MainActivity is on screen (between its onStart and onStop). */
    @Volatile
    var shown = false

    private var wakeAt = 0L

    /** JARVIS is showing as a sheet over another app, not as the full app. */
    @Volatile
    var compact = false
        private set

    /** True when [intent] is an assistant press JARVIS should answer. */
    fun take(context: Context, intent: Intent?): Boolean {
        if (intent?.action != Intent.ACTION_ASSIST) return false
        intent.action = null          // a config change re-delivers the intent: take it once
        if ((intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) return false
        // Any app can send ASSIST to an exported activity, and this one opens the mic:
        // only honour it once the user has made JARVIS their assistant.
        // ponytail: Android 9 and older have no RoleManager to ask.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q &&
            context.getSystemService(RoleManager::class.java)?.isRoleHeld(RoleManager.ROLE_ASSISTANT) != true
        ) return false
        capture(context)
        press(SystemClock.elapsedRealtime())
        return true
    }

    @Synchronized
    internal fun press(now: Long) {
        pressedAt = now
    }

    /**
     * The "Talk to Jarvis" tile (TalkTile): a press, and MainActivity comes up as the sheet
     * ([takeWake]). Process-local, like [surfaceForWake]: only the tile calls it.
     */
    fun pressFromTile(context: Context) {
        capture(context)
        pressFromTile(SystemClock.elapsedRealtime())
    }

    internal fun pressFromTile(now: Long) {
        press(now)
        markWake(now)
    }

    /** A press whose JARVIS never came up: drop it, and the sheet with it. */
    @Synchronized
    fun clearPress() {
        pressedAt = 0L
        wakeAt = 0L
        screen = null
    }

    // ── "This": what the user was looking at (MASTERPLAN idea 3) ──

    /** The most screen text handed to JS: about 1,500 tokens. */
    private const val SCREEN_CHARS = 6_000
    /** A capture older than this is not what the user is looking at now. */
    private const val SCREEN_FRESH_MS = 60_000L

    private data class Screen(val app: String, val label: String, val text: String, val at: Long)

    private var screen: Screen? = null

    /**
     * Read the app JARVIS is about to cover, now, before the sheet draws: once it does,
     * Android no longer lists that app's window (JarvisAccessibilityService.coveredScreen).
     * Needs app control (the accessibility service); without it, or with JARVIS itself on
     * screen, nothing is kept. Kept in memory only, until JS takes it ([takeScreen]).
     */
    private fun capture(context: Context) {
        val read = try {
            JarvisAccessibilityService.instance?.coveredScreen(SCREEN_CHARS)
        } catch (_: RuntimeException) {
            null
        }
        val label = read?.let {
            try {
                val pm = context.packageManager
                pm.getApplicationLabel(pm.getApplicationInfo(it.app, 0)).toString()
            } catch (_: Exception) {
                it.app
            }
        }
        keepScreen(read?.app, label ?: "", read?.text ?: "", SystemClock.elapsedRealtime())
        // Kept in the event log too, only while its "This" switch is on (EventLog, F3).
        read?.let { EventLog.onScreen(context, it.app, label ?: "", it.text) }
    }

    /** Keep a capture (nothing when [app] is null: an older one must not stand in for it). */
    @Synchronized
    internal fun keepScreen(app: String?, label: String, text: String, at: Long) {
        screen = app?.let { Screen(it, label.ifBlank { it }, text, at) }
    }

    /** The capture, once (`assist_screen`): app package, its name, and its words. */
    @Synchronized
    fun takeScreen(now: Long = SystemClock.elapsedRealtime()): Triple<String, String, String>? {
        val s = screen ?: return null
        screen = null
        if (now - s.at > SCREEN_FRESH_MS) return null
        return Triple(s.app, s.label, s.text)
    }

    /**
     * "Hey Jarvis" heard while JARVIS is off screen: bring it up as the sheet. JS's own
     * wake handling then takes the command and answers; the WebView, paused about a
     * minute after JARVIS left the screen, resumes with it. Not on a locked or dark
     * screen, and not while a phone task drives another app: there the wake runs unseen,
     * as before. Process-local, so no other app can open JARVIS listening this way.
     * Android allows the start from the background while app control (the accessibility
     * service) is on; otherwise it's refused and nothing changes.
     */
    fun surfaceForWake(context: Context) {
        if (shown || NativeOperator.isRunning()) return
        if (context.getSystemService(KeyguardManager::class.java)?.isKeyguardLocked != false) return
        if (context.getSystemService(PowerManager::class.java)?.isInteractive != true) return
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
        capture(context)
        markWake(SystemClock.elapsedRealtime())
        try {
            context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        } catch (e: RuntimeException) {
            // Keep the wake mark: the notification below can still bring JARVIS up.
        }
        // Android often refuses a background activity start silently (no
        // exception): the wake beeped and then nothing listened or replied
        // (owner 2026-12-23). A full-screen-intent notification is the
        // sanctioned way up; it is cancelled the moment the app shows.
        wakeNotice(context, launch)
    }

    private const val WAKE_NOTIF_ID = 4202
    private const val WAKE_CHANNEL_ID = "jarvis_wake_surface"

    private fun wakeNotice(context: Context, launch: Intent) {
        try {
            val nm = context.getSystemService(Context.NOTIFICATION_SERVICE)
                as android.app.NotificationManager
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                nm.createNotificationChannel(
                    android.app.NotificationChannel(
                        WAKE_CHANNEL_ID, "Hey Jarvis",
                        android.app.NotificationManager.IMPORTANCE_HIGH,
                    ),
                )
            }
            val pending = android.app.PendingIntent.getActivity(
                context, 4202,
                Intent(launch).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP),
                android.app.PendingIntent.FLAG_UPDATE_CURRENT or android.app.PendingIntent.FLAG_IMMUTABLE,
            )
            val notif = androidx.core.app.NotificationCompat.Builder(context, WAKE_CHANNEL_ID)
                .setSmallIcon(context.applicationInfo.icon)
                .setContentTitle("JARVIS is listening")
                .setContentText("Tap to talk")
                .setPriority(androidx.core.app.NotificationCompat.PRIORITY_HIGH)
                .setCategory(androidx.core.app.NotificationCompat.CATEGORY_CALL)
                .setFullScreenIntent(pending, true)
                .setContentIntent(pending)
                .setAutoCancel(true)
                .setTimeoutAfter(20_000L)
                .build()
            nm.notify(WAKE_NOTIF_ID, notif)
        } catch (e: RuntimeException) {
            // No notice is better than a crash in the wake path.
        }
    }

    /** The app is on screen: the wake notice has done its job. */
    fun clearWakeNotice(context: Context) {
        try {
            (context.getSystemService(Context.NOTIFICATION_SERVICE)
                as android.app.NotificationManager).cancel(WAKE_NOTIF_ID)
        } catch (e: RuntimeException) {
        }
    }

    @Synchronized
    internal fun markWake(now: Long) {
        wakeAt = now
    }

    /** True once, when MainActivity is coming up because of [surfaceForWake] or the tile. */
    @Synchronized
    fun takeWake(now: Long = SystemClock.elapsedRealtime()): Boolean {
        val at = wakeAt
        wakeAt = 0L
        return at != 0L && now - at < 15_000L // cold starts take longer than 3 s
    }

    /** True once per press. */
    @Synchronized
    fun consume(now: Long = SystemClock.elapsedRealtime()): Boolean {
        val at = pressedAt
        pressedAt = 0L
        return at != 0L && now - at < FRESH_MS
    }

    /**
     * See-through (on) or the normal opaque app. Needs Android 11 (`setTranslucent` is
     * public from API 30); below that, and if Android refuses, JARVIS stays the full app.
     * Main thread only. Never finish() or recreate() here: tao ends the process with the
     * activity.
     */
    fun setCompact(activity: Activity, on: Boolean) {
        if (on != compact && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) translucent(activity, on)
    }

    @RequiresApi(Build.VERSION_CODES.R)
    private fun translucent(activity: Activity, on: Boolean) {
        if (on && !activity.setTranslucent(true)) return
        if (!on) activity.setTranslucent(false)
        compact = on
        paint(activity)
        if (on) hideUntilSheet(activity)
    }

    /**
     * A JARVIS already in Recents comes back showing its last frame, the full app, until
     * JS polls the press and hides it: the full HUD flashed before the sheet (2026-11-29).
     * Hide the WebView, give the page the sheet class here, and show it again once that
     * state is ready to draw (Android's documented INVISIBLE → onComplete → VISIBLE).
     * The timeout is a floor: a WebView that never answers must not stay hidden.
     */
    private fun hideUntilSheet(activity: Activity) {
        val web = activity.findViewById<ViewGroup>(android.R.id.content)?.getChildAt(0) as? WebView ?: return
        val show = Runnable { web.visibility = View.VISIBLE }
        web.visibility = View.INVISIBLE
        web.postDelayed(show, 600L)
        web.evaluateJavascript("document.documentElement.classList.add('assist-compact')") {
            web.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
                override fun onComplete(requestId: Long) {
                    web.removeCallbacks(show)
                    show.run()
                }
            })
        }
    }

    /**
     * Window and WebView background for the current mode. A transparent window background
     * also gives the window an alpha channel (DecorView picks the format from it). Called
     * again once the WebView exists, because wry paints its configured colour on a new
     * WebView after MainActivity's onWebViewCreate hook runs.
     */
    fun paint(activity: Activity) {
        val color = if (compact) Color.TRANSPARENT else OPAQUE
        activity.window.setBackgroundDrawable(ColorDrawable(color))
        // wry makes the WebView the content view.
        activity.findViewById<ViewGroup>(android.R.id.content)?.getChildAt(0)?.setBackgroundColor(color)
    }
}
