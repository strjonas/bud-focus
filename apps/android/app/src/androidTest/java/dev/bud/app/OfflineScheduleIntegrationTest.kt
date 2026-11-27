package dev.bud.app

import android.net.ConnectivityManager
import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class OfflineScheduleIntegrationTest {
    @Test fun cachedSessionExpiresWithNoConnectionOrFetch() {
        assumeTrue(Build.MODEL.contains("sdk_gphone"))
        val instrumentation=InstrumentationRegistry.getInstrumentation()
        val id=InstrumentationRegistry.getArguments().getString("sessionId")
        assumeTrue("Supply the short emulator test's sessionId",id!=null)
        val context=instrumentation.targetContext
        assertNull("Disconnect only the emulator's networking first",context.getSystemService(ConnectivityManager::class.java).activeNetwork)
        val store=Store(context)
        val session=store.sessions().single {it.raw.getString("id")==id}
        assertTrue("Test must start during the short active interval",Policy.activeRules(listOf(session),System.currentTimeMillis()).isNotEmpty())
        assertTrue("Only short development sessions may be waited on",session.end-System.currentTimeMillis()<180_000)
        while(System.currentTimeMillis()<=session.end+100)Thread.sleep(100)
        assertTrue(Policy.activeRules(store.sessions().filter {it.raw.getString("id")==id},System.currentTimeMillis()).isEmpty())
        assertEquals("The cached schedule remains available offline",session.raw.toString(),store.sessions().single {it.raw.getString("id")==id}.raw.toString())
    }
}
