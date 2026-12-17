# SwiftLoad Chrome Download Bridge

This Manifest V3 extension sends HTTP(S) links to SwiftLoad's loopback-only desktop bridge. The app must be running. The extension can add links via the context menu or toolbar button; optional auto-capture forwards new browser downloads and cancels Chrome's transfer only after SwiftLoad acknowledges it.

## Get it from GitHub Releases

Open [SwiftLoad Releases](https://github.com/Manixpcshot/SwiftLoad/releases/latest) and download the asset named **SwiftLoad-Chrome-Extension.zip**. Extract that ZIP to a permanent folder before loading it in Chrome.

## Install (Chrome requires user confirmation)

1. Start SwiftLoad and open **Settings → Chrome extension**. Copy the per-user connection token.
2. In Chrome, visit `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked**, and select the extracted `chrome-extension` folder.
3. Open the SwiftLoad extension popup, paste the token, and select **Connect**.
4. Enable **Auto-capture direct downloads** only if desired. Alternatively right-click a link and choose **Download link with SwiftLoad**.

The token is stored in the user's SwiftLoad configuration folder and in Chrome extension storage. The bridge listens only on `127.0.0.1:43129`, requires the token, and accepts browser-extension origins. Never share the token.

### Limitations

Chrome does not permit desktop apps to silently install extensions; the user must load or install the extension. The bridge re-requests the URL through SwiftLoad and cannot transfer Chrome profile cookies, POST bodies, or browser-only authentication, so protected downloads may fail. `blob:`, `data:`, and non-HTTP(S) downloads are not forwarded. If auto-capture cannot contact SwiftLoad, Chrome's own download is left alone.
