package dev.bud.app

import android.net.ConnectivityManager
import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

class CacheRestoreIntegrationTest {
    @Test fun rebootKeepsCredentialAndExpiredCacheWithoutNetwork() {
        assumeTrue(Build.MODEL.contains("sdk_gphone"))
        val id=InstrumentationRegistry.getArguments().getString("sessionId")
        assumeTrue(id!=null)
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        assertNull(context.getSystemService(ConnectivityManager::class.java).activeNetwork)
        val store=Store(context)
        assertNotNull("Keystore credential survives reboot",store.token())
        val session=store.sessions().single {it.raw.getString("id")==id}
        assertTrue("The supplied development session has expired",session.end<=System.currentTimeMillis())
        assertTrue(Policy.activeRules(listOf(session),System.currentTimeMillis()).isEmpty())
    }
}
