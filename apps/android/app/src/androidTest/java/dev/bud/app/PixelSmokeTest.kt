package dev.bud.app

import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test

/**
 * Opt-in fixture setup/cleanup. Actual blocking is checked after instrumentation exits, because
 * instrumentation temporarily interrupts Android's accessibility binding.
 */
class PixelSmokeTest {
    @Test
    fun prepareTargetProfile() {
        assumeTrue(
            InstrumentationRegistry.getArguments().getString("authorizedPixelTest") == "true"
        )
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val store = Store(context)
        assertNotNull("Keep the existing pairing", store.deviceId())
        store.setCatalogSharing(
            true
        ) // Explicitly approved by this owner; other installations default to opt-in.
        Sync.fetch(context)
        assertTrue(
            "Named launcher picker must find our target",
            AppCatalog.read(context).any {
                it.id == "dev.bud.testtarget" && it.name == "Bud Test Target"
            },
        )
        Sync.action(
            context,
            "/device/profiles",
            JSONObject()
                .put("id", "pixel-smoke-v2")
                .put("name", "Pixel smoke test")
                .put("apps", JSONArray().put("dev.bud.testtarget"))
                .put("reels", false),
        )
        assertTrue(
            "Named profile must be installed",
            store.snapshot().getJSONArray("profiles").let { array ->
                (0 until array.length()).any {
                    array.getJSONObject(it).getString("id") == "pixel-smoke-v2"
                }
            },
        )
    }

    @Test
    fun cleanupTargetProfile() {
        assumeTrue(
            InstrumentationRegistry.getArguments().getString("authorizedPixelTest") == "true"
        )
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        Sync.action(context, "/device/delete-profile", JSONObject().put("id", "pixel-smoke-v2"))
        Sync.syncCatalog(context, true)
    }
}
