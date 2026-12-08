# OmniLight HTTP API

The hub serves this API on the same port as the interface. It has no authentication (see *Security* in the README); write requests must come from the hub's own pages or from a tool that sends no `Origin` header.

| Method | Path | Role |
|---|---|---|
| GET | /api/lights | state of every light (for a Cololight: its shape and a summary of its creations) |
| PATCH | /api/lights/:id | change a light, e.g. `{"on": true}`, `{"brightness": 60}`, `{"color": {"h": 240}}` |
| POST | /api/lights/:id/reconnect | start a new series of reconnection attempts for an unreachable light |
| GET | /api/favorites | favourites of both modes |
| POST | /api/favorites/white, /api/favorites/colour | add a favourite |
| DELETE | /api/favorites/:mode/:id | remove a favourite |
| GET / POST | /api/programs | list / create programs |
| PUT / PATCH / DELETE | /api/programs/:id | replace / enable-disable (`{"enabled": …}`) / delete |
| POST | /api/programs/:id/start, /test, /stop, /restart | run, test (lights return to their previous state 5 s after the end), stop, restart |
| POST | /api/programs/preview | next run of a trigger, e.g. `{"type": "sun", "event": "sunset", "offset": -30}` → `{"nextRun", "base"}` |
| GET | /api/music | capture status, running test, test results |
| PUT / DELETE | /api/music/lamps/:id | put a light in Music mode / change `ambiance`, `method`, `rate`; leave Music mode |
| POST / DELETE | /api/music/test | start (`{"lamp", "method"}`) / stop the speed test |
| GET | /api/music/stats?since=… | measurements received per second since a time |
| WebSocket | /api/music/stream | measurements sent by the page that captures the sound (hub pages only) |
| PUT / DELETE | /api/cololight/:id/shape | save (`{"hexes": [{q, r}…], "leds"?}`) / clear the Cololight's shape |
| POST | /api/cololight/:id/creations | new creation (`{"name"?, "frames", "interval"?, "mesh"?}`), shown at once |
| GET / PUT / DELETE | /api/cololight/:id/creations/:cid | read / change (and show) / delete a creation |
| POST | /api/cololight/:id/creations/:cid/show | show a creation |
| PUT / DELETE | /api/cololight/:id/preview | preview without changing the state (`{"leds"}` or `{"frames", "interval"}`) / end the preview |
| GET | /api/events | Server-Sent Events: `hub` (time zone, version), `snapshot` (all lights), then `light` (one light), `lightdetails` (Cololight shape and creations), `lightframe` (live preview in Music mode), `programs`, `favorites`, `music`, `musictest`, `notice` (messages shown to the user) |

Data lives in `data/` (JSON files with a format version, upgraded by the hub at startup). An unreadable file is kept aside as `name.json.unreadable-<date>` and the hub starts that file afresh.
