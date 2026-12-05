# Demo harness

labber running against an in-memory Proxmox with a made-up world, for trying
the UI without a Proxmox node and for recording the animations in the main
README. Nothing here is part of the image (`.dockerignore` leaves `demo/`
out), and nothing in it is real: lab names, vmids (9xxx), MACs
(`02:00:00:…`), UUIDs and addresses (192.0.2.0/24, 198.51.100.0/24 and
10.99.0.0/20) are all invented.

```bash
cd demo
npm install          # Playwright only; it drives your installed Google Chrome
npm start            # http://localhost:8199, sign in as demo / labberdemo
npm run record       # re-record every GIF into docs/media/
npm run record -- checkpoints labber-mgmt   # just these
HEADED=1 npm run record -- new-lab          # watch it play
```

`npm start` and `npm run record` both start from a clean world in
`demo/.data`: golden templates for six vendors, three labs (two deployed
through labber's own deploy code), a labber gateway with DHCP reservations
and port forwards, and one checkpoint. The demo listens on 127.0.0.1 only.
Recording needs ffmpeg on the PATH.

| File | What it is |
|---|---|
| `server.js` | seeds the world, patches the fakes in, starts labber |
| `seed.js` | templates, lab files, settings and the demo login |
| `fake-proxmox.js` | VMs, power, clones, bridges, snapshots and backups (builds on `test/checkpoints-fake.js`) |
| `fake-gateway.js` | the labber gateway: answers labber's SSH commands (uci, leases, probes) |
| `stage.js` | the recording window: fixed size, a visible pointer, human-paced typing |
| `scenes.js` | one function per GIF |
| `record.js` | runs the scenes and turns each video into a GIF |

The setup wizard scene talks HTTPS to the wizard tests' fake Proxmox
(`test/fake-pve.js`, on 127.0.0.1:8006, reached as `pve.example.test`). Its
admin login there is `root@pam` / `rootpw`.

The web reverse proxy animation (`docs/media/reverse-proxy.gif`) is the one
recorded on a real labber, since it shows a real appliance's own web UI; it is
cropped to the labber window, so nothing else of that labber shows.
