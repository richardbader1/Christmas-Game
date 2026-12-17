# Christmas Movie Pitch

Christmas Movie Pitch is a local party game for 3–12 players. Open `index.html` in a browser, choose **Create Local Game**, and pass the device for private card reveals. Pitches are spoken and the Producer starts the pitch timer.

## Stage 1 architecture

- `index.html` contains the decks, game rules, interface, and save handling. It runs directly from disk with zero runtime dependencies.
- Game state records the Host separately from the current Producer. The Host can pause, resume, restart, or end the session and can also write or produce. Round state records the Producer, eligible writers, rotation history, and the next Producer when known. Rendering and browser storage consume that state. Local roles rely on players passing the shared device to the appropriate person.
- Sequential rotation follows the setup order. Random rotation draws from players who have yet to produce in the current cycle. Manual rotation gives the Host that same group to choose from. Fixed rotation keeps the initial Producer in place.
- Each browser saves progress locally. Older saves resume with their current round and scores, sequential rotation, and the first listed player as Host.

## Development and tests

No installation or build is needed. Edit `index.html` and reload it in a browser. To run the local game logic checks with Node.js:

```sh
node --test
```

There are no environment variables. Local game rules and decks require no network connection.

## Proposed connected multiplayer architecture

The connected stage will move the shared deck, rotation, phase, timer, and scoring rules into a module usable by local play and the Node.js room server. The server will own connected room state and check the authenticated participant, role, and phase before accepting each action. Clients will receive public room state and a separate private view for each player they control. Shared screens will receive only public state. Server deadlines will drive the countdown on every connected device.

Room codes and invitation links will identify rooms. Server-issued session credentials will identify participants and restore their seats after reconnecting. Hosting, joining, QR invitations, multi-device testing, and internet deployment belong to the connected stages. Stage 1 has no server to start or deploy.
