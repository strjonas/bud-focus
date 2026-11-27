package dev.bud.app

import android.content.Context
import android.content.Intent
import org.json.JSONArray
import org.json.JSONObject

object AppCatalog {
    data class App(val id: String, val name: String)

    fun read(context: Context): List<App> =
        context.packageManager
            .queryIntentActivities(
                Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER),
                0,
            )
            .map {
                App(
                    it.activityInfo.packageName,
                    it.loadLabel(context.packageManager)
                        .toString()
                        .replace(Regex("[\\x00-\\x1f\\x7f]"), " ")
                        .trim()
                        .take(80)
                        .ifEmpty { it.activityInfo.packageName },
                )
            }
            .distinctBy { it.id }
            .sortedBy { it.name.lowercase() }
            .take(400)

    fun json(apps: List<App>) =
        JSONArray(apps.map { JSONObject().put("id", it.id).put("name", it.name) })
}
