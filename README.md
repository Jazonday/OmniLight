# OmniLight

**English** · [Français](README.fr.md)

A local hub and web app to control smart lights from several brands in one place, without the cloud. Built with the help of Claude (Anthropic).

OmniLight runs on a PC or a home server (Node.js or Docker) and serves a web interface for desktop and phone.

## Features

- **Lights**: on/off, white (brightness, colour temperature), colour, with suggestions and favourites.
- **Music mode**: lights react to the sound played on a PC (beat pulse, spectrum colours, slow ambience). The sound never leaves the PC: only measurements are sent to the hub.
- **Cololight**: shape editor, built-in effects, your own static or animated drawings (LED by LED), and music effects that use every LED.
- **Programs**, run by the hub even when the app is closed:
  - *simple mode*, like a phone alarm: timer, alarm, sunrise/sunset, repeat cycles, fades;
  - *block mode*, Scratch-style (Blockly): triggers, actions, waits, conditions, signals between programs.
- **Photosensitivity guard**: at most 3 flashes per second per light, whatever the source (interface, programs, music, animations).
- **Unreachable lights**: 5 reconnection attempts, then a ↻ button to try again.
- **Settings** (gear icon, top right): language (English, French) and theme (system, dark, light).

## Tested hardware

- **AISIRER bulbs** (Wi-Fi, Tuya platform, local protocol 3.3), controlled with [tuyapi](https://github.com/codetheweb/tuyapi). Other Tuya bulbs using the same data points (DP 20 to 28) may work but have not been tested.
- **Cololight** (model OD_WE_QUAN, hexagon modules), controlled over its local UDP protocol.

## Quick start

Requires Node.js 18 or later.

```bash
npm install
cp config.example.json config.json   # then fill in your lights
npm start
```

Open the address shown in the terminal (`http://localhost:3000` on the same PC). To try the interface without any light: `npm run demo`.

## Configuration (`config.json`)

| Key | Role |
|---|---|
| `devices` | Your lights. Tuya: `name`, `id`, `key` (local key), `ip`, optional `kelvin` range (e.g. `{ "min": 2700, "max": 6500 }`). Cololight: `name`, `"type": "cololight"`, `ip`. |
| `timezone` | Time zone used by programs, e.g. `Europe/Paris`. Defaults to the system's; **required under Docker** (UTC otherwise). |
| `location` | `{ "latitude", "longitude" }` for sunrise and sunset, computed locally. Without it, sun-based programs stay inactive. |
| `hosts` | Extra host names used to open the interface (e.g. a domain behind a reverse proxy). IP addresses, `localhost` and the machine name are always accepted; any other name is refused. |

Give your lights a fixed IP (DHCP reservation on your router). The hub prints its time zone and time at startup: check them.

### Getting the local key of a Tuya bulb

A Tuya bulb only accepts local commands encrypted with its *local key*. The Smart Life / Tuya Smart app never shows it; you get it through a free Tuya developer account:

1. Create an account on the [Tuya IoT Platform](https://iot.tuya.com) (separate from your app account).
2. *Cloud → Development → Create Cloud Project*: industry *Smart Home*, and the data center matching your app account's region.
3. In the project: *Devices → Link Tuya App Account*, then scan the QR code from the Smart Life / Tuya Smart app (*Me* tab, scan icon).
4. Note the project's *Access ID* and *Access Secret*, then run one of these wizards: it lists each device with its `id` and `key`.
   ```bash
   npx @tuyapi/cli wizard          # Node.js
   python -m tinytuya wizard       # Python (pip install tinytuya)
   ```

The local key changes if the bulb is reset or paired again: run the wizard again. A Tuya bulb accepts only **one local connection at a time**: while the hub runs, other local tools cannot connect to it.

## Docker

```bash
cp config.example.json config.json
cp docker-compose.example.yml docker-compose.yml   # adapt it to your setup
mkdir -p data && sudo chown 1000:1000 data         # the hub runs as user "node" (uid 1000)
docker compose up -d --build
docker compose logs -f omnilight
```

- `config.json` is mounted read-only; `data/` keeps favourites, programs, music settings, shapes and drawings.
- The example compose file sits behind Traefik with Authentik forward auth: adapt the labels to your own proxy, or publish port 3000. Add the domain you use to `hosts`.
- The lights are reached from the container (Tuya over TCP, Cololight over UDP 8900): the default Docker network is enough, no `network_mode: host` needed.
- With Docker 29 or later, Traefik must be 3.6.1 or later, or it no longer sees the containers' labels.
- Update: `git pull`, then `docker compose up -d --build`.

## Music mode

Put a light in **Music** mode on its page, choose an ambience, then click **Capture this PC's sound** on the PC that plays the music.

- Browsers only allow audio capture on `http://localhost` or over **HTTPS**: to capture from another machine, serve OmniLight over HTTPS (reverse proxy).
- The browser asks for an audio input. To capture the desktop sound on Linux, [Easy Effects](https://github.com/wwmm/easyeffects) provides a *Monitor of Easy Effects Sink* source carrying what applications play: choose it when the browser asks.
- Without sound (capture stopped, tab closed, 5 s of silence), the light goes back to its previous setting.
- Music changes light quickly: a warning reminds this (photosensitive epilepsy), and the flash guard applies.

## Security

OmniLight has **no login**: anyone who can reach the hub can control the lights. It is meant for a trusted network; protect it as suits your setup (VLAN, VPN, authenticating reverse proxy…). To restrict it to the machine itself: `HOST=127.0.0.1 npm start`.

Built-in protections: requests from other websites and from unknown host names are refused (DNS rebinding), scripts only come from the hub (Content-Security-Policy), and only hub pages may send audio measurements.

## Development

```bash
npm test          # hub tests
npm run test:ui   # interface tests in Chromium (needs: npm install --no-save playwright)
```

- `hub/`: Node.js server: lights (`devices/`), programs, music, HTTP API (`http/`).
- `public/`: the web interface (plain JavaScript, no build step); `public/js/i18n/` holds the translations.
- `shared/`: code used by both (colours, flash guard, music catalogue, Cololight shapes).
- `COLOLIGHT_LOG=1 npm start` logs every command sent to a Cololight and its answer.
- HTTP API: see [docs/API.md](docs/API.md).

## Licence

GPL v3 or later ([LICENSE](LICENSE)). Barlow font: SIL Open Font License (`public/fonts/OFL.txt`). Blockly: Apache 2.0 (`public/vendor/blockly/LICENSE.txt`).
