package dev.bud.testtarget

import android.app.Activity
import android.os.Bundle
import android.widget.TextView

class MainActivity : Activity() {
    private fun report(visible: Boolean) {
        filesDir.resolve("visibility").writeText(if (visible) "visible" else "hidden")
    }

    override fun onResume() {
        super.onResume()
        report(true)
    }

    override fun onPause() {
        report(false)
        super.onPause()
    }

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        setContentView(
            TextView(this).apply {
                text = "Bud test target\nThis app has no permissions or personal data."
                textSize = 24f
                setPadding(40, 100, 40, 40)
            }
        )
    }
}
