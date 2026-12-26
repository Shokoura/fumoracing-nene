Touhou Fumo Racing server
=========================

The whole game with online rooms and Quick Match. It runs by itself: no nenecookie, database or accounts.

Start
  1. Install Node.js 18 or newer from https://nodejs.org (nothing else to install).
  2. Windows: double-click start.bat.   Mac / Linux: ./start.sh   (or: node server.mjs)
  3. Open http://localhost:8080/ , type a name, press Play.

Play with others
  Same Wi-Fi: they open the "on your network" address the server prints. Allow Node.js if the firewall asks.
  Internet: put this folder on a server or a Node.js host (start command: npm start), or forward the port on
  your router. For https, put nginx, Caddy or Cloudflare in front, let it pass on WebSockets and the Host
  header, and set TRUST_PROXY=true.
  In the game: Online > Quick Match, or Create Room and share the code. Up to 4 players in a race, bots fill the rest.
  Rooms are kept in memory: run one copy of the server; a restart closes them.

Settings
  Port          node server.mjs 9000   (or the PORT variable; HOST=127.0.0.1 keeps it to this computer)
  Texts, links  fumoracing/custom.json
  Own music     fumoracing/music/  (see list.txt there)
  Kart speed    SPEED in fumoracing/js/kart.js   (1 = the original's speed, now 1.2)
  Bots          DIFFICULTY, the "normal" line, in fumoracing/js/race.js   (gang: 0 = no attacks)
  Admin cheats  only on the server's own computer: http://localhost:8080/play/?admin

Names are typed in, not checked: anyone can use any name. There is no login, so anyone with the address can play.
Progress is saved in each player's browser.

The game's models, art, music and characters belong to their owners (the fan game's authors, Team Shanghai Alice,
and the Alphakind font's maker). Ask for their permission before you put it online for everyone.
