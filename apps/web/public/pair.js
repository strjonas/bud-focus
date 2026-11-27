// The one-use code arrives in the fragment, so it never reaches the server
// in a URL. The same code fetches a short download ticket by POST.
const code = decodeURIComponent(location.hash.slice(1)).trim();
history.replaceState(null, "", location.pathname);
const server = location.origin,
  $ = (id) => document.getElementById(id),
  ua = navigator.userAgent,
  iphone = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1),
  android = /Android/i.test(ua),
  mac = !iphone && /Macintosh/.test(ua);
if (/^[A-Za-z0-9_-]{8,100}$/.test(code)) {
  const query = "server=" + encodeURIComponent(server) + "&code=" + encodeURIComponent(code);
  $("open").href = android
    ? "intent://pair?" + query + "#Intent;scheme=bud;package=dev.bud.app;S.browser_fallback_url=" + encodeURIComponent(server + "/guide") + ";end"
    : "bud://pair?" + query;
  $("server").textContent = new URL(server).host;
  $("code").textContent = code;
  $("ready").hidden = false;
  if (iphone) {
    $("steps").hidden = true;
    $("iphone").hidden = false;
  } else if (android || mac) {
    $("title").textContent = android ? "Add this phone to Bud" : "Add this Mac to Bud";
    $("get-text").textContent = android
      ? "Get Bud. Android may warn about installing from your browser: Bud is not in the Play Store yet. Already have Bud? Skip to step 2."
      : "Get Bud, open the download and move Bud to Applications. Already have Bud? Skip to step 2.";
    if (mac) {
      $("terminal").hidden = false;
      $("command").textContent = "curl -fsSL " + server + "/install/mac | sh -s -- " + code;
    }
    $("download").addEventListener("click", async () => {
      const status = $("status");
      status.hidden = false;
      status.textContent = "Starting the download…";
      try {
        const response = await fetch("/device/download-ticket", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code }),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) {
          status.textContent = body.message || "This setup link expired. Ask your assistant for a new one.";
          return;
        }
        location.assign("/get/" + (android ? "android" : "macos-filter") + "?ticket=" + encodeURIComponent(body.ticket));
        status.textContent = "Downloading. Then continue with step 2.";
      } catch {
        status.textContent = "Bud could not be reached. Check your connection and try again.";
      }
    });
  } else {
    $("get").hidden = true;
    $("pair-text").textContent = "Bud runs on Android phones and Apple Silicon Macs. Open this link on that device, or type the server and code into Bud.";
    $("open").hidden = true;
  }
} else $("missing").hidden = false;
