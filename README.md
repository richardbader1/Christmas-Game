# Christmas Movie Pitch

Christmas Movie Pitch is a party game for 3–12 players. Use **Create Local Game** to play on one device, or **Host Online Game** to run a room across several devices. The Producer starts each pitch timer and awards the greenlight.

## Play locally

Open `index.html` directly in a browser and choose **Create Local Game**. Pass the device for private card reveals. Local games work offline with spoken pitches and browser-saved progress. Older saves retain their round and scores.

## Host an online room

Install Node.js 22 or later. From this folder, run:

```sh
npm ci
npm start
```

In Windows PowerShell, use `npm.cmd ci` and `npm.cmd start` if script execution is disabled.

1. Open `http://localhost:3000`, choose **Host Online Game**, and enter a display name.
2. Share the five-character code, invitation link, or QR code from the lobby. On the same Wi-Fi network, each player can also open `http://<host-computer-ip>:3000` and enter the code. If the generated invitation picks the wrong address on a machine with multiple adapters, open the game at its Wi-Fi address or set `PUBLIC_ORIGIN`.
3. Players sharing a device can use **Add player on this device** and **Pass device**. For a TV or projector, open **Open shared screen**.
4. The Host can save settings before starting with at least three connected participants. During preparation, writers see their own cards and can mark themselves ready. Spoken pitches are the default. The Host can enable written notes or require a movie title.
5. To reconnect, reopen the invitation in the same browser profile or choose **Reconnect** from **Join Online Game**. If the Producer disconnects, the Host can resume once they return or appoint a replacement and redeal the current round.

## Architecture and tests

- `index.html` contains the offline game and shared rules. `room-rules.cjs` loads those rules for the Node server. `rooms.cjs` owns room membership, authoritative timers, roles, private views, and synchronized game progression. `online.js` presents the room state and polls for changes about once a second.
- A room code finds a room. An unguessable device credential stored in the browser identifies its participants. Each action is checked against that identity, the current round, phase, and role. The server sends private cards and draft pitches only to the selected participant on their registered device.
- The only runtime package is `qrcode-generator`, used on the server to create invitation QR codes without an external service.
- Run `npm test` (or `npm.cmd test` in PowerShell) for local and connected rules tests. To exercise the complete browser flow, open the host and two players in separate browser profiles, then open the shared screen in another window. Play through greenlight voting, reload one player, and reconnect while the room is still active.

## Internet deployment

Deploy the project to a Node.js host that supports a long-running web process. Run `npm ci` and `npm start`, serve the same public domain over HTTPS, and set `PUBLIC_ORIGIN` to its HTTPS URL. A reverse proxy can terminate HTTPS and forward requests to the Node port. Use one running instance because active rooms live in process memory.

| Environment variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `0.0.0.0` | Interface the Node server listens on. Use `127.0.0.1` behind a proxy on the same computer. |
| `PORT` | `3000` | HTTP port for the Node server. |
| `PUBLIC_ORIGIN` | Request origin with LAN address detection for localhost | Base URL for invitation links, QR codes, and shared screens. |
| `HOST_GRACE_SECONDS` | `30` | Time after the Host's last heartbeat before another connected participant can take over. |
| `ROOM_TTL_MINUTES` | `120` | Time without participant activity before a room expires. |

## Current limitations

- Restarting the server clears online rooms. A participant reconnects from the browser profile that holds their room credential.
- Room updates arrive on the next poll. Countdowns use server deadlines and continue between polls.
- Online rooms use the built-in decks. Card Library edits and local saves stay on the device.
- For spoken pitches across locations, use a separate voice call. The room synchronizes gameplay and optional written pitches.
