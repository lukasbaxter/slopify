# Slopify brain

A recommender that learns how your household listens and how every song
sounds. It runs in a container of its own, on the same machine as Slopify or
another one, and Slopify's **Brain plugin** talks to it. Optional: Slopify
works without it and picks by its own rules whenever the brain is off, slow,
busy or still learning.

| It learns from | |
|---|---|
| How songs sound | [CLAP](https://huggingface.co/laion/larger_clap_general) audio embeddings, two 10 s clips per song |
| Your listening | plays, how long each played, skips, likes, hidden songs |
| The moment | local time, day, weather ([Open-Meteo](https://open-meteo.com), no key; only when you name a city), device |

It listens to every song once, then to new ones as they arrive. With that
alone it:

- **finds songs that sound like a song** ("more like this");
- **finds songs that sound like words**: type a vibe ("rainy sunday morning,
  soft guitar") and it finds the songs that *sound* like it (CLAP
  understands words and audio in one space);
- **makes the Daily Mixes by sound** (the plugin's setting *Daily Mixes by
  sound*): each is the artist plus the songs that sound most like the
  artist's songs you play most. A Daily Mix stays the same all day.

From the listening it trains a model, every night and when it has heard a
fifth more songs, and with that it:

- **picks what plays next**: smart shuffle, autoplay when the queue runs
  out, stations.

A new server has too little listening to learn from: until there are a few
hundred plays older than two weeks there is no model, the Brain task says
so, and Slopify picks what plays next by its own rules.

Songs it cannot decode are listed in `GET /undecodable`: usually a damaged
file.

## Add it

Make a key, start the brain with it, and give the same key to Slopify.

```
openssl rand -hex 32        # the key
```

```yaml
# compose.yaml
services:
  brain:
    build:
      context: ./brain            # this folder of the Slopify source
      args: { GPU: cpu }          # or nvidia, intel, amd
    restart: unless-stopped
    ports: ["8097:8097"]
    environment:
      BRAIN_KEY: ${BRAIN_KEY}                    # from .env, not written here
      SLOPIFY_URL: http://<slopify machine>:8096 # as this container reaches Slopify
    volumes:
      - ./data:/data
    # NVIDIA (needs the NVIDIA Container Toolkit):
    #   deploy: { resources: { reservations: { devices: [{ driver: nvidia, count: all, capabilities: [gpu, utility] }] } } }
    # Intel Arc:  devices: ["/dev/dri"]
    # AMD:        devices: ["/dev/kfd", "/dev/dri"]
```

Then in Slopify, **Dashboard › Plugins › Brain**: switch it on, fill in
*Brain service* (`<brain machine>:8097`) and *Key*. Or from the command line,
inside Slopify's container:

```
slopify plugin brain enable
slopify plugin brain set address <brain machine>:8097
slopify plugin brain set key -        # reads the key from standard input
```

It shows up under **Dashboard › Tasks › Brain** with what it is doing.
The key lets its holder read your library and everyone's listening from
Slopify: keep it in `.env` (mode 600), and use the addresses of your own
network, not a public name.

## Images

One Dockerfile, one build argument for the card:

| `GPU=` | For | Notes |
|---|---|---|
| `nvidia` | GeForce / RTX, driver 570+ | |
| `intel` | Arc A / B series | |
| `amd` | ROCm | not tested on a real card yet |
| `cpu` | no card | slow to listen (a few songs a second), fine to answer |

Needs about 3.5 GB of GPU memory while it listens (none with `cpu`), a few
GB of RAM, and ~1 GB of disk per 100k songs plus the model (~1 GB,
downloaded once from Hugging Face).

## When it works

In the Brain plugin's settings:

| Setting | |
|---|---|
| Use it for what plays next | off = Slopify's own picks; it keeps learning |
| Daily Mixes by sound | off = artists and genres that go with the artist |
| Power | Full, Normal (10 min on, 10 off), Light (5 on, 15 off), or don't use the graphics card |
| Heavy work from / until | e.g. 1 and 7 = only overnight |
| Pause while anyone is listening | it reads each song once; turn on if your disks are slow |
| Where you listen | a city, for the weather |

The Brain task's schedule is when it retrains (nightly at 04:00 by
default); **Run now** retrains right away. The rules only hold back
listening and training. Answering takes milliseconds and is never held.

## Environment

| Variable | Default | |
|---|---|---|
| `BRAIN_KEY` | | the same as in the plugin's settings, required |
| `SLOPIFY_URL` | `http://127.0.0.1:8096` | Slopify as this container reaches it |
| `DEVICE` | `auto` | `auto` (Intel, then NVIDIA/AMD, then CPU), `xpu`, `cuda`, `cpu` |
| `THREADS` | all | processor threads the models may use |
| `EMBED_WORKERS` | `3` | songs read at once |
| `HOST` / `PORT` | `0.0.0.0` / `8097` | |
| `LAT` / `LON` | | instead of the plugin's *Where you listen* |
| `TZ` | Slopify's | local time, if the location doesn't say |
| `MIN_EXAMPLES` | `300` | plays (older than two weeks) it takes before a model is trained |

`GET /status` (with the key in `X-Brain-Key`) has the details, including how
well the last training did against picking by artist and genre alone.

`POST /photo` (is a picture a photo of a person, and the person cut out) is
kept from the earlier Slopify; nothing in the rebuilt one asks for it yet.

## Develop

The tests need Python 3.11 or newer; the last ones need torch and ffmpeg,
which the CPU image has:

```
docker build --build-arg GPU=cpu -t slopify-brain:cpu brain/
docker run --rm -v "$PWD/brain/tests:/app/tests:ro" slopify-brain:cpu \
  sh -c "pip -q install pytest && python -m pytest -q -p no:cacheprovider tests"
```
