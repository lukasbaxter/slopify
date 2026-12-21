#!/bin/bash
# Makes the UI tests' music folder: tagged tones with coloured covers (needs ffmpeg).
#   uitest-music.sh <folder>
# 37 short songs (25-31 s, so a song ends within a test) in six albums, one of them classical
# with two discs, some songs by two artists; and 12 long ones (150 s, so a song never ends
# under a gesture) in three albums, two of those with synced lyrics beside them.
set -euo pipefail
W="$1"; rm -rf "$W/music" "$W/art"; mkdir -p "$W/music" "$W/art"; cd "$W"
command -v ffmpeg >/dev/null || { echo "ffmpeg is needed to make the test music (brew install ffmpeg)" >&2; exit 1; }
ff() { ffmpeg -v error -y "$@" </dev/null; }

cover() { ff -f lavfi -i "gradients=s=640x640:c0=${2}:c1=${3}:x0=0:y0=0:x1=640:y1=640:d=1" -frames:v 1 "art/${1}.jpg"; }
cover red 0xC0392B 0x641E16; cover blue 0x2471A3 0x85C1E9; cover orange 0xE67E22 0xF9E79F; cover teal 0x148F77 0x0B5345
cover purple 0x8E44AD 0xD2B4DE; cover gold 0xB7950B 0x1C2833; cover pink 0xE84393 0x2D3436
cover navy 0x1B2A49 0x4FC3F7; cover brick 0x8D2B0B 0xFFB74D; cover moss 0x33691E 0xDCEDC8
ff -f lavfi -i "gradients=s=1600x700:c0=0x2471A3:c1=0xE84393:c2=0xF9E79F:n=3:x0=0:y0=0:x1=1600:y1=700:d=1" -frames:v 1 art/backdrop.jpg

n=0
# folder album cover trackno title artist albumartist year genre seconds [composer] [disc]
mk() {
  n=$((n+1)); d="music/$1/$2"; mkdir -p "$d"
  extra=(); [ -n "${11:-}" ] && extra+=(-metadata "composer=${11}"); [ -n "${12:-}" ] && extra+=(-metadata "disc=${12}")
  ff -f lavfi -i "sine=frequency=$((220+n*23)):duration=${10}" -i "art/$3.jpg" -map 0:a -map 1:v -c:a libmp3lame -b:a 64k -ac 1 -c:v copy \
    -id3v2_version 3 -disposition:v attached_pic \
    -metadata "title=$5" -metadata "artist=$6" -metadata "album_artist=$7" -metadata "album=$2" -metadata "track=$4" -metadata "date=$8" \
    -metadata "genre=$9" ${extra[@]+"${extra[@]}"} "$d/${12:+d${12} }$(printf %02d "$4") $5.mp3"
}
short() { echo $((25 + n % 7)); }

i=0; for t in "Polar Night" "Solar Wind" "Green Curtain" "Magnetic North" "Tromsø" "Ionosphere" "Daybreak Over Ice" "A Very Long Song Title That Should Truncate With An Ellipsis At The End"; do
  i=$((i+1)); mk "Aurora Lane" "Northern Lights" red $i "$t" "Aurora Lane" "Aurora Lane" 2019 Ambient "$(short)"; done
i=0; for t in "Meltwater" "Clear as Glass" "Undertow" "Delta" "Silt" "Oxbow" "Headwaters" "Confluence" "Rapids" "Still Pool" "Estuary" "Sea at Last"; do
  i=$((i+1)); a="Aurora Lane"; [ $i = 3 ] && a="Aurora Lane; Milo Finch"; [ $i = 7 ] && a="Aurora Lane feat. Milo Finch"
  mk "Aurora Lane" "Glass Rivers" blue $i "$t" "$a" "Aurora Lane" 2022 Electronic "$(short)"; done
mk "Aurora Lane" "Ember - Single" orange 1 "Ember" "Aurora Lane" "Aurora Lane" 2023 Electronic "$(short)"
i=0; for t in "Low Tide" "Driftwood" "Salt" "Harbour Wall"; do
  i=$((i+1)); mk "Aurora Lane" "Low Tide EP" teal $i "$t" "Aurora Lane" "Aurora Lane" 2021 Ambient "$(short)"; done
i=0; for t in "Paper Boats" "Origami" "Fold Here" "Crease" "Regatta" "Sinking Slowly"; do
  i=$((i+1)); a="Milo Finch"; [ $i = 2 ] && a="Milo Finch; Aurora Lane"
  mk "Milo Finch" "Paper Boats" purple $i "$t" "$a" "Milo Finch" 2020 Folk "$(short)"; done
i=0; for t in "Aria" "Variatio 1" "Variatio 2" "Variatio 3"; do
  i=$((i+1)); mk "Johann Sebastian Bach" "Goldberg Variations" gold $i "$t" "Clara Voss" "Clara Voss" 1981 Classical "$(short)" "Johann Sebastian Bach" 1; done
i=0; for t in "Variatio 16 Ouverture" "Aria da Capo"; do
  i=$((i+1)); mk "Johann Sebastian Bach" "Goldberg Variations" gold $i "$t" "Clara Voss" "Clara Voss" 1981 Classical "$(short)" "Johann Sebastian Bach" 2; done

i=0; for t in "Low Water" "Breakwater" "Harbour Lights" "Slack Tide"; do
  i=$((i+1)); mk "Blue Harbour" "Tides" navy $i "$t" "Blue Harbour" "Blue Harbour" 2018 Rock 150; done
i=0; for t in "Kindling" "Slow Burn" "A Very Long Song Title That Does Not Fit On One Line At All" "Ash"; do
  i=$((i+1)); mk "Red Kiln" "Ember Days" brick $i "$t" "Red Kiln" "Red Kiln" 2017 Rock 150; done
i=0; for t in "Curtain" "Cue Light" "Prompt Side" "Strike"; do
  i=$((i+1)); mk "Tide Pool" "Understudy" moss $i "$t" "Tide Pool" "Tide Pool" 2016 Jazz 150; done

# Synced lyrics: a line every 3.5 s, to the end of the song.
lrc() {
  local file="$1"; shift; local lines=("$@") t=30 k=0; : > "$file"
  while [ $t -lt 1450 ]; do
    printf '[%02d:%02d.%d0]%s\n' $((t / 600)) $((t / 10 % 60)) $((t % 10)) "${lines[$((k % ${#lines[@]}))]}" >> "$file"
    t=$((t + 35)); k=$((k + 1))
  done
}
lrc "music/Blue Harbour/Tides/01 Low Water.lrc" "Low water at the harbour wall" "The boats are leaning on the sand" "Lanterns swing along the quay" \
  "Wait for the tide to turn again" "Salt on the rope and on the hand" "Grey gulls circle over the bar" "Somebody whistles from the stair" "Wait for the tide to turn again"
lrc "music/Blue Harbour/Tides/02 Breakwater.lrc" "Stone on stone against the swell" "Count the waves and lose the count" "Every seventh one comes over" "Hold the line and hold your ground"

cp art/pink.jpg "music/Aurora Lane/artist.jpg"; cp art/backdrop.jpg "music/Aurora Lane/backdrop.jpg"
cp art/purple.jpg "music/Milo Finch/artist.jpg"; cp art/navy.jpg "music/Blue Harbour/artist.jpg"
rm -rf art
echo "$(find music -name '*.mp3' | wc -l | tr -d ' ') songs" >&2
