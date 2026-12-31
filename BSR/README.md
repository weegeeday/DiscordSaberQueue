# SaberQueue

Song request queue mod for Beat Saber powered by **SaberQueue** (`https://bsr.weegeeday.com`).

> Based on **Cherry** by **Auros Nexus** (MIT License — see [LICENSE](LICENSE)).

## Features
- Automatically creates a live SaberQueue room on Beat Saber launch (with **Start / End Session** controls in-game).
- Displays the active **8-character Room Code**, connection status (`Connected` / `Reconnecting` / `Offline`), **Copy Code**, and **Open /manage** buttons in the request view.
- Real-time WebSocket sync with keepalive and automatic reconnect backoff.
- Detects and syncs installed plugins (`NoodleExtensions`, `Chroma`, `MappingExtensions`, `Cinema`) so the Discord Activity blocks maps requiring missing mods.
- In-game queue management: **Play / Download**, **Skip**, **Move Up / Down**, **Open / Close Queue**, and **History** (with **Requeue**).
- Keeps Cherry's local map/ban filters optional on the mod side (rejected requests are automatically removed from the server).

## Credits
- Original mod: [Cherry](https://github.com/Auros/Cherry) by Auros Nexus (MIT License)
