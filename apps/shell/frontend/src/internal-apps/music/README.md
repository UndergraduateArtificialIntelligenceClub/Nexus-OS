# Music and Spotify Connect

The Python engine uses Spotify's [Authorization Code flow with PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow).
The existing execution gateway already handles approval and receipts, so direct Web API calls keep playback in that path without a separate MCP server or client secret.

## Connect

1. Run the local engine on 127.0.0.1 port 8000. Use a Spotify Premium account with access to your Spotify developer app.
2. Add `http://127.0.0.1:8000/api/v1/spotify/callback` to the app's redirect URIs.
3. Expand Settings, enter the public client ID under Spotify and choose **Connect Spotify**. Finish authorization in the browser within five minutes.
4. Start a track in Spotify on the device you want to control. Open **Music** in Nexus. The card refreshes every six seconds.

Tokens stay in the engine process. Disconnect in Settings to clear them. Sign in again after an engine restart. This integration targets one user on a local desktop. Spotify streams the audio on the active device.

## Commands

Try saying or typing “pause Spotify”, “play Spotify”, “next track on Spotify”, “previous track on Spotify”, “set Spotify volume to 40 percent” or “play Northern Lights on Spotify”. Search starts the first matching track. Volume buttons adjust the current device by ten percentage points when supported.

The widget submits the same requests through the agent. The reversible-write policy controls approval. The Settings and player endpoints expose connection state and track metadata only, with no playback endpoint that bypasses the gateway.

## Verification

Run `npm test`, `npm --prefix apps/shell/frontend run typecheck` and `npm run build` from the repository root. The Spotify tests mock external calls. For a live check, approve a pause, decline a skip, verify the track stays selected and disconnect in Settings.
