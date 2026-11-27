package dev.bud.app

import android.os.Build
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import java.io.File

/** Optional real-backend emulator test. A one-use pairing file is supplied by the developer. */
class PairingIntegrationTest {
    @Test fun pairsFetchesAndAcknowledgesWithKeystoreCredential() {
        assumeTrue("This setup test is only for the disposable emulator",Build.FINGERPRINT.contains("generic") || Build.MODEL.contains("sdk_gphone"))
        val args = InstrumentationRegistry.getArguments()
        val path = args.getString("pairingFile")
        assumeTrue("Supply -e pairingFile to run the real-backend setup test",path != null)
        val input = JSONObject(File(path!!).readText())
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        Sync.pair(context,input.getString("server"),input.getString("code"),"Bud Android emulator")
        val store = Store(context)
        assertNotNull(store.deviceId())
        assertTrue(store.token()!!.startsWith(store.deviceId()+"."))
        assertEquals(store.deviceId(),store.snapshot().getString("deviceId"))
        assertTrue(store.snapshot().getLong("version") > 0)
    }
}
