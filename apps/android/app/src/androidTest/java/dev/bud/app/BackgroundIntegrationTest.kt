package dev.bud.app

import android.content.Intent
import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/** Developer-only tests for the disposable emulator; never shipped in the app. */
class BackgroundIntegrationTest {
    private fun emulator() = assumeTrue(Build.MODEL.contains("sdk_gphone"))
    @Test fun closeSetupScreen() {
        emulator()
        val instrumentation=InstrumentationRegistry.getInstrumentation()
        val activity=instrumentation.startActivitySync(Intent(instrumentation.targetContext,MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        instrumentation.runOnMainSync {activity.moveTaskToBack(true)}
        assertNotNull(Store(instrumentation.targetContext).deviceId())
    }
    @Test fun observesPushAndInstalledVersionWithoutFetching() {
        emulator()
        val args=InstrumentationRegistry.getArguments()
        val expected=args.getString("expectedVersion")?.toLong()
        val after=args.getString("pushAfter")?.toLong()
        assumeTrue("Supply expectedVersion and pushAfter for this real-backend test",expected!=null&&after!=null)
        val store=Store(InstrumentationRegistry.getInstrumentation().targetContext)
        val deadline=System.currentTimeMillis()+45_000
        while(System.currentTimeMillis()<deadline&&(store.snapshot().optLong("version")<expected!!||store.lastPushReceivedAt()<=after!!))Thread.sleep(250)
        assertTrue("An actual FCM message must reach Bud",store.lastPushReceivedAt()>after!!)
        assertTrue("Push must cause authenticated state installation",store.snapshot().optLong("version")>=expected!!)
    }
}
