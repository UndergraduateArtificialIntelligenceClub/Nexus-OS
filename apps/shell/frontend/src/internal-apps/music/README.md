# Music and Spotify Connect

The Python engine uses Spotify's [Authorization Code flow with PKCE](https://developer.spotify.com/documentation/web-api/tutorials/code-pkce-flow).
The existing execution gateway already handles approval and receipts, so direct Web API calls keep playback in that path without a separate MCP server or client secret.

## Reference for issue #62

The team provided Brahma's [Spotify controller](https://github.com/RaghavSethi006/Brahma-Ai-Evo/blob/main/actions/spotify_controller.py) and [MCP server](https://github.com/RaghavSethi006/Brahma-Ai-Evo/tree/main/actions/spotify_mcp_server) as behavioral references. Nexus implements the requested controls independently. No Brahma source or assets are included. See the [upstream license](https://github.com/RaghavSethi006/Brahma-Ai-Evo/blob/main/LICENSE).

| Requested behavior | Nexus implementation |
| --- | --- |
| Play, pause, next and previous | Control the active Spotify Connect device |
| Adjust volume | Change device volume without changing system audio |
| Search and play | Start the first matching track |
| No connected account | Offer Windows media keys and Spotify links on Windows, or show setup instructions on other platforms |

## Windows desktop mode

Leave the Spotify client ID blank and open Music. Choose **Open Spotify**, start a song manually, then use **Play / Pause**, **Previous** or **Next**. These controls send media keys to the active Windows media session, which can be a browser or another player. The volume buttons adjust system volume. Search opens Spotify results so you can choose a track. Spotify's playback and skip limits still apply.

Try “open Spotify”, “Spotify search Northern Lights”, “desktop media toggle”, “desktop media next”, “desktop media previous” or “desktop media volume down”. Each action uses the existing approval policy. A successful key dispatch cannot confirm which app handled it. The engine must run on the same interactive Windows desktop as the player.

## Connect for Premium playback and track details

1. Run the local engine on 127.0.0.1 port 8000. Use a Spotify Premium account with access to your Spotify developer app.
2. Add `http://127.0.0.1:8000/api/v1/spotify/callback` to the app's redirect URIs.
3. Expand Settings, enter the public client ID under Spotify and choose **Connect Spotify**. Finish authorization in the browser within five minutes.
4. Start a track in Spotify on the device you want to control. Open **Music** in Nexus. The card refreshes every six seconds.

Tokens stay in the engine process. Disconnect in Settings to clear them. Sign in again after an engine restart. This integration targets one user on a local desktop. Spotify streams the audio on the active device.

## Commands

Try saying or typing “pause Spotify”, “play Spotify”, “next track on Spotify”, “previous track on Spotify”, “set Spotify volume to 40 percent” or “play Northern Lights on Spotify”. Search starts the first matching track. Volume buttons adjust the current device by ten percentage points when supported.

“Play music on Spotify” resumes playback. Use “play track named Music on Spotify” to search for that title instead. The widget uses this explicit wording for every search.

The widget submits requests through the agent. The reversible-write policy controls approval. The Settings and player endpoints expose connection state and track metadata only, with no playback endpoint that bypasses the gateway.

## Verification

Run `npm test`, `npm --prefix apps/shell/frontend run typecheck` and `npm run build` from the repository root. The Spotify tests mock external calls. For a live check, approve a pause, decline a skip, verify the track stays selected and disconnect in Settings.
