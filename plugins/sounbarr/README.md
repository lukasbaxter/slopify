# Sounbarr: Lidarr and slskd

You tell Lidarr which albums you want. Sounbarr looks for them on Soulseek
with slskd, and when an album is in, Lidarr checks it, names the files and puts
them in your music folder. Slopify shows it right away.

It is the usual Navidrome, Lidarr and slskd setup, with this plugin in the
place of Soularr.

    Lidarr: "wanted"  ->  Sounbarr  ->  slskd: search, download
                                          |
    your music folder  <-  Lidarr: import  <-  download folder

## A. You have none of it yet

You need Docker, and this repository on the machine. All commands are run in
its folder, the one with `compose.yaml`.

1. **Your user:** run `id -u` and `id -g`. Those two numbers are `PUID` and
   `PGID`. This user must be able to write in your music folder, because
   Lidarr puts the albums there.
2. **Settings:** `cp .env.example .env`, and fill in:
   - `MUSIC_PATH` and `DOWNLOADS_PATH`: real folders on your machine
   - `PUID`, `PGID`
   - `LIDARR_API_KEY` and `SLSKD_API_KEY`: run `openssl rand -hex 16` twice
   - `SOULSEEK_USER`, `SOULSEEK_PASSWORD`, `SLSKD_WEB_PASSWORD`: make them up
   - remove the `#` before `COMPOSE_PROFILES=sounbarr`
3. **Start:** `docker compose up -d --build`. The first time takes some minutes.
   If it says `folders` did not complete: `docker compose logs folders` says what is
   missing in `.env`.
4. **Lidarr**, at `http://<this machine>:8686` (or your `LIDARR_PORT`). It first
   asks for a username and password of your choosing. Then *Settings, Media
   Management, Add Root Folder*:
   - Name: anything
   - Path: `/music` (exactly this, it is the name inside the container)
   - Monitor: **None**. With *All Albums*, Lidarr wants everything ever made by
     every artist you have.
   - Quality Profile: *Any*. With *Lossless*, Lidarr refuses MP3s; then take MP3
     out of the plugin's formats too.
   - Metadata Profile: *Standard*
5. **Slopify**, at `http://<this machine>:8096` (or your `SLOPIFY_PORT`). First
   time: sign in as `admin`, with the password from `docker compose logs slopify`.
   Click your picture, *Dashboard, Plugins*, and *Settings* beside
   *Sounbarr (Lidarr + slskd)*. Paste the two API keys from `.env` and press Save.
   (With `compose.host.yaml`, change the two addresses too: see "Addresses".)
6. Press **Check the setup**. Every line should have a ✓; one with a ✗ says what
   to change and where.
7. **Switch it on**, and try **Get an album** with an artist and an album. **What
   is it doing?** shows how it goes.
8. When that works, and you want everything on Lidarr's list to come by itself:
   switch on *Fetch everything Lidarr wants*.

## B. You have Lidarr and slskd already

Leave `COMPOSE_PROFILES` out; only the plugin is set up.

1. slskd has to be version **0.26 or newer**.
2. Fill in the settings:

   | Setting | What to fill in |
   |---|---|
   | Lidarr address, slskd address | How *Slopify* reaches them. On another machine: `http://<its address>:<port>` |
   | Lidarr API key | Lidarr: *Settings, General, Security* |
   | slskd API key | One of `web: authentication: api_keys` in `slskd.yml`, with `role: readwrite` or `administrator` |
   | Download folder, as Lidarr sees it | The folder where slskd saves finished downloads, by its path *inside Lidarr's container* |
   | Music folder, as Lidarr sees it | Lidarr's root folder |

3. Save, and press **Check the setup** until every line has a ✓. Nothing is
   fetched yet.
4. If you run **Soularr**: let its downloads finish, then stop it. The two would
   fetch the same albums twice.
5. Switch the plugin on and try one album with **Get an album**.
6. Then switch on *Fetch everything Lidarr wants*. It searches for one album a
   minute, so a list of 4,000 takes three days at the very least.

## Folders: the same folder can have two names

A container sees a folder by the name it was mounted under. Sounbarr tells
Lidarr "import what is in this folder", so it needs the name *Lidarr* knows:

| On the machine | In slskd | In Lidarr | Fill in |
|---|---|---|---|
| `/srv/downloads` | `/downloads` | `/downloads` | `/downloads` |
| `/srv/downloads` | `/app/downloads` | `/data/slskd` | `/data/slskd` |

What matters is that it is one and the same folder on the machine.

## Addresses: which port

- Slopify in the same compose file: `http://lidarr:8686` and `http://slskd:5030`.
  Always these ports, whatever `LIDARR_PORT` and `SLSKD_PORT` are: those are for
  your browser.
- Slopify with `network_mode: host`, or outside Docker: `http://127.0.0.1:` and
  `LIDARR_PORT` and `SLSKD_PORT` from `.env`.
- Behind a reverse proxy: `https://media.example.org/lidarr` works when Lidarr's
  URL Base is `/lidarr` and the proxy asks for no login of its own. The direct
  address is simpler.

## Changing something later

After a change in `.env`: `docker compose up -d` (`restart` does not read it).
Another port for Lidarr or slskd: change the address in the plugin too, if
Slopify is on the host network. Another `PUID`: the folders of Lidarr and slskd
keep their old owner, so
`sudo chown -R <PUID>:<PGID> <DATA_PATH>/slskd <DATA_PATH>/slskd-incomplete <DATA_PATH>/lidarr <DOWNLOADS_PATH>`.

## What it does and does not do

- It fetches what you ask for. With *Fetch everything Lidarr wants* on, also the
  rest of Lidarr's list: an album a minute, newest first, three on their way at
  once. What you ask for goes first.
- It takes an album only when one person has every track of it, in a format you
  accept.
- When someone stops sending, it tries another, three in all. What was not found
  is looked for again after a week. What Lidarr refuses is not downloaded a
  second time until then.
- Switched off, downloads that were going on finish in slskd. They are filed when
  you switch it on again.
- It never deletes anything. What Lidarr will not import stays in the download
  folder under `sounbarr/`, and *What is it doing?* says why. Clear it out
  yourself now and then.
- It does not replace music you have with better files.

## When something is off

| You see | Look at |
|---|---|
| Nothing happens | **What is it doing?** The first line says what stopped it. All of it: `docker compose logs slopify` |
| `cannot be reached ... no machine or container of that name` | The address: see "Addresses" above |
| `did not accept the API key` | The key in Slopify against the one in `.env`. After a change in `.env`: `docker compose up -d` |
| `slskd is not signed in to Soulseek` | Wrong password, or somebody has that name already: pick another |
| slskd keeps restarting | `docker compose logs slskd`. Mostly a folder the user of `PUID` cannot write in: `DOWNLOADS_PATH`, or `slskd` and `slskd-incomplete` in `DATA_PATH` |
| `Lidarr would not import it` | The reason is behind it. Import by hand in Lidarr: *Wanted, Manual Import* |
| In Lidarr but not in Slopify | Lidarr and Slopify have to have the same music folder on the machine |
