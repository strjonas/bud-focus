package dev.bud.app

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class Store(context: Context) {
    private val app = context.applicationContext
    private val prefs = app.getSharedPreferences("bud", Context.MODE_PRIVATE)
    private val cache = AtomicFile(File(app.filesDir, "schedules.json"))
    private fun key(): SecretKey {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (ks.containsAlias("bud-device")) return ks.getKey("bud-device", null) as SecretKey
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
            init(KeyGenParameterSpec.Builder("bud-device", KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
        }.generateKey()
    }
    @Synchronized fun saveCredential(server: String, deviceId: String, token: String) {
        val previousDeviceId=this.deviceId()
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, key()) }
        val encrypted = cipher.doFinal(token.toByteArray(Charsets.UTF_8))
        require(prefs.edit().putString("server", server).putString("deviceId", deviceId)
            .putString("token", Base64.encodeToString(encrypted, Base64.NO_WRAP))
            .putString("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP)).commit())
        if(previousDeviceId!=null&&previousDeviceId!=deviceId)cache.delete()
    }
    fun server() = prefs.getString("server", null)
    fun deviceId() = prefs.getString("deviceId", null)
    @Synchronized fun token(): String? {
        val encoded = prefs.getString("token", null) ?: return null
        val iv = Base64.decode(prefs.getString("iv", null), Base64.NO_WRAP)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128,iv)) }
        return String(cipher.doFinal(Base64.decode(encoded,Base64.NO_WRAP)),Charsets.UTF_8)
    }
    @Synchronized fun snapshot(): JSONObject = try {
        JSONObject(String(cache.readFully(),Charsets.UTF_8))
    } catch (_: java.io.FileNotFoundException) { JSONObject().put("version",0).put("sessions",JSONArray()) }
    @Synchronized fun install(incoming: JSONObject) {
        require(incoming.getString("deviceId") == deviceId())
        val old = snapshot()
        require(incoming.getLong("version") >= old.optLong("version",0)) { "Old state refused" }
        val now = System.currentTimeMillis()
        val merged = Policy.merge(Policy.parseSessions(old.getJSONArray("sessions"),deviceId()!!),
            Policy.parseSessions(incoming.getJSONArray("sessions"),deviceId()!!),now,incoming.optInt("policyVersion",1)>=2,
            incoming.optInt("policyVersion",1))
        val saved = JSONObject(incoming.toString()).put("sessions",JSONArray(merged.map { it.raw }))
        val stream = cache.startWrite()
        try { stream.write(saved.toString().toByteArray(Charsets.UTF_8)); cache.finishWrite(stream) }
        catch (e: Exception) { cache.failWrite(stream); throw e }
    }
    fun sessions(): List<Policy.Session> = deviceId()?.let { Policy.parseSessions(snapshot().getJSONArray("sessions"),it) } ?: emptyList()
    fun setStatus(message: String) { prefs.edit().putString("status",message).apply() }
    fun status() = prefs.getString("status","Not paired")!!
    fun setPushToken(value: String) { prefs.edit().putString("pushToken",value).apply() }
    fun pushToken() = prefs.getString("pushToken",null)
    fun recordPush() { prefs.edit().putLong("lastPushReceivedAt",System.currentTimeMillis()).commit() }
    fun lastPushReceivedAt() = prefs.getLong("lastPushReceivedAt",0)
    fun catalogSharing() = prefs.getBoolean("catalogSharing",false)
    fun setCatalogSharing(value: Boolean) { prefs.edit().putBoolean("catalogSharing",value).remove("catalogSignature").commit() }
    fun catalogSignature() = prefs.getString("catalogSignature",null)
    fun setCatalogSignature(value: String) { prefs.edit().putString("catalogSignature",value).commit() }
}
