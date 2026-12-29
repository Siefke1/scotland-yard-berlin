# Scotland Yard Berlin

A self-hosted, real-world game of hide and seek for phones. Team Jagd (hunters) chases Team Flucht (hunted) across the city. The interface is in German.

## Features
- Two modes: hunted become visible live when hunters are close, or are caught automatically
- Timed location updates, head start, time limit, play area (Berlin Ringbahn or a circle)
- Configurable bonuses for both teams, team and group chat
- U-/S-Bahn lines on the map, games survive server restarts

## Requirements
- Node.js 18 or newer
- A free [Mapbox](https://www.mapbox.com/) **public** token (`pk.…`). Never use a secret (`sk.…`) token.
- HTTPS for phones (browsers only share location over HTTPS)

## Setup
```bash
git clone <your-repo-url>
cd <repo-folder>
npm install
cp .env.example .env      # then edit .env (needs Node 20.12+, otherwise set the variables in your shell)
node fetch-lines.js       # optional: download U-/S-Bahn lines and stations once
npm start                 # http://localhost:3000
```

For phones, deploy to any Node host or use a tunnel, for example `cloudflared tunnel --url http://localhost:3000`.

To test without moving, open the page on `localhost`, join a game and choose "Dev: Standort faken" in the menu. Every click on the map then sets your location (10 m accuracy) until you switch it off. For several players, use separate browsers or profiles.

Optional: place your own transit map image at `public/netzplan.jpg` to get a zoomable "Netzplan" button. None is included, for licensing reasons.

## Playing
1. Open "Spielleitung", enter the admin password, adjust the settings and create a game.
2. Players open the site, enter the game code and a name, and pick a team.
3. The person who created the game joins too, then presses "Spiel starten".

Keep the page open and the screen on: mobile browsers stop location updates in the background.

## Privacy and security
- Player names, locations, chats and each player's route (for the review after the game) are stored in `save.json` on your server. Routes are shown to all players once the game is over. Finished games are deleted after 1 hour, inactive ones after 12 hours. Tell your players.
- Anyone with the URL and game code can join. There is no limit on password attempts, so use a long admin password.
- Your Mapbox token is visible to players (normal for public tokens). Use a separate token you can revoke.
- This is a hobby project for playing with friends, not a hardened public service.

## Credits
Maps by [Mapbox](https://www.mapbox.com/) (usage is subject to their terms). Line data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL. Zoom by [Panzoom](https://github.com/timmywil/panzoom).

## License
[MIT](LICENSE)
