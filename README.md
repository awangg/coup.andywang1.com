# 1312.andywang1.com

A small site for playing games with friends. Someone starts a room, everyone else joins with its four-letter code, and the host picks a game and starts it. There are no accounts.

## Running locally

You need Node 24.2 or newer. It runs the TypeScript directly, so there is no build step.

```sh
npm ci
npm start       # http://localhost:3000, or set PORT
npm test
npm run check   # type checking
```

To try a game by yourself, join from separate browser profiles. Tabs in the same profile share a seat.

## Organization

One server runs every game. It handles the rooms, and each game plugs in its own rules and screens.

```
src/
  server.ts          rooms, seats, hosting, the turn clock, WebSockets, static files
  address.ts         who a connection is from
  random.ts          unpredictable randomness, for shuffling
  game.ts            the Game interface: everything the server needs from a game
  games/
    index.ts         the list of games
    coup/
      index.ts       connects the Coup engine to the Game interface
      engine.ts      the rules
    mahjong/         the same, plus score.ts for winning hands and RULES.md for the house rules
public/              plain HTML, CSS and JavaScript, with no build step
  index.html
  shell.js           connection, home screen, lobby, game picker and room controls
  style.css          shared styles
  games/
    coup/
      client.js      the table and controls
      style.css
    mahjong/
  assets/            images, in a folder per game
test/
  server.test.ts     rooms and connections, over real WebSockets
  games/
    coup/
      engine.test.ts
    mahjong/         also plays whole random hands
```

A few rules keep the games separate:

- **Games never import the server or each other.** The server only uses a game through the `Game` interface, and never looks inside its state.
- **Game state is plain data.** Engine functions return a new state and leave the old one unchanged, which keeps the rules easy to test.
- **The server decides everything.** Browsers send moves, and the engine checks them. Each player is sent only what they may see, so secrets such as other players' hands never leave the server.

### Adding a game

1. Write the rules in `src/games/<game>/engine.ts`, with tests in `test/games/<game>/`.
2. Implement `Game` in `src/games/<game>/index.ts`. Take care with `view`, which decides what each player can see.
3. Add it to `src/games/index.ts`.
4. Build its screens in `public/games/<game>/`, with images in `public/assets/<game>/`. The top of `public/shell.js` lists what `client.js` provides, including limits such as `largeScreen`.
5. Add it to `GAMES` in `public/shell.js`, which sets the order of the game picker.

Use the same id for `<game>` everywhere. A game marked `comingSoon` is listed in the picker but can't be chosen, so it only needs step 5 and a `client.js`.

## Deployment

The site runs as a single container:

```sh
docker compose up -d --build
```

This builds and starts the `games` service on port 3000. Set `PORT` to publish it on a different one.

Some limits are per person, going by IP address: open rooms, connections and wrong room codes. Behind reverse proxies, set `TRUST_PROXY` to how many there are (usually 1), or everyone will share those limits. Leave it unset otherwise, since it lets visitors fake their address. WebSockets are only accepted from the site's own pages, so set `SITE_HOST` if it isn't at `1312.andywang1.com` and the proxy changes the `Host` header.

Rooms are kept in memory, so restarting or updating the server ends any games in progress.
