# Scotland Yard Berlin

A self-hosted, real-world game of hide and seek for phones. Team Jagd (hunters) chases Team Flucht (hunted) across the city. The interface is in German. I recommend meeting with some friends in a bar, have a beverage, discuss the rules and once the timer starts run, so your friends have to pay the bill!

## Screenshots

Click a screenshot to open the gallery.

| 1. See everyone on an interactive map | 2. Chat with friends and foes | 3. Use powerful bonuses | 4. Don't get caught! | 5. Game recap |
|:---:|:---:|:---:|:---:|:---:|
| <a href="docs/screenshots/README.md#1-see-everyone-on-an-interactive-map"><img src="docs/screenshots/decoy.png" width="140" alt="Hunted player's map with two hunters nearby and a decoy placed at a false location"></a> | <a href="docs/screenshots/README.md#2-chat-with-friends-and-foes"><img src="docs/screenshots/hunters.png" width="140" alt="Hunter's map: a hunter reaches the decoy and writes &quot;Das war ein Köder!&quot; (that was a decoy) in the chat"></a> | <a href="docs/screenshots/README.md#3-use-powerful-bonuses"><img src="docs/screenshots/sonar.png" width="140" alt="Hunter's screen announcing a 60-second sonar with 1000 m range that found one hunted player"></a> | <a href="docs/screenshots/README.md#4-dont-get-caught"><img src="docs/screenshots/live.png" width="140" alt="Hunted player's screen with a red border and LIVE warning while two hunters are at the same station"></a> | <a href="docs/screenshots/README.md#5-game-recap"><img src="docs/screenshots/recap.png" width="140" alt="Recap after the game with each player's route in its own color, direction arrows and the place of capture"></a> |

## Features
- Two modes: 
    - hunted become visible live when hunters are close
    - they are caught automatically when close
- Timed location updates, head start, time limit, play area (Berlin Ringbahn or a custom circle)
- Configurable bonuses for both teams, team and group chat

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
node fetch-lines.js       # optional: download U-/S-Bahn lines, stations and main bus routes once
npm start                 # http://localhost:3000
```

For phones, deploy to any Node host or use a tunnel, for example `cloudflared tunnel --url http://localhost:3000`.

Recommended: place your own transit map image at `public/netzplan.jpg` to get a zoomable "Netzplan" button. None is included, for licensing reasons.

## Playing
1. Open "Spielleitung", enter the admin password, adjust the settings and create a game.
2. Players open the site, enter the game code and a name, and pick a team.
3. The person who created the game joins too, then presses "Spiel starten".

Keep the page open and the screen on: mobile browsers stop location updates in the background.

## Privacy and security
- Player names, locations, chats and each player's route (for the review after the game) are stored in `save.json` on your server. Routes are shown to all players once the game is over. Finished games are deleted after 1 hour, inactive ones after 12 hours. Tell your players.
- Anyone with the URL and game code can join. There is no limit on password attempts, so use a long admin password if you're all about security.
- Your Mapbox token is visible to players (normal for public tokens). Use a separate token you can revoke.
- This is a hobby project for playing with friends, not a hardened public service.

## Credits
Maps by [Mapbox](https://www.mapbox.com/) (usage is subject to their terms). Line data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL. Zoom by [Panzoom](https://github.com/timmywil/panzoom).

## License
[MIT](LICENSE)
