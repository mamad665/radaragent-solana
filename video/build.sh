#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf
FONT2=/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf
SRC=../shots/full3.png

dur() { ffprobe -v error -show_entries format=duration -of csv=p=0 "$1"; }

# 1) per-segment narration (sentence files + 0.35s gaps)
for s in 1 2 3 4 5; do
  ffmpeg -v error -y -i s${s}a.mp3 -i s${s}b.mp3 \
    -filter_complex "[0:a]apad=pad_dur=0.35[a0];[a0][1:a]concat=n=2:v=0:a=1[a]" \
    -map "[a]" seg${s}.mp3
done

# 2) scene crops (1440x810 -> 1920x1080)
ffmpeg -v error -y -i "$SRC" -vf "crop=1440:810:0:0,scale=1920:1080" scene1.png
ffmpeg -v error -y -i "$SRC" -vf "crop=1440:810:0:230,scale=1920:1080" scene2.png
ffmpeg -v error -y -i "$SRC" -vf "crop=1440:810:0:1010,scale=1920:1080" scene3.png
ffmpeg -v error -y -i "$SRC" -vf "crop=1440:810:0:1960,scale=1920:1080" scene4.png

# 3) closing card (textfile= avoids drawtext escaping issues)
printf 'RadarAgent' > t1.txt
printf 'Solana long-tail market agent - research, monitor, decide' > t2.txt
printf 'Data by CoinGecko API' > t3.txt
printf 'Live demo: mamad665.github.io/radaragent-solana' > t4.txt
printf 'Code: github.com/mamad665/radaragent-solana' > t5.txt
ffmpeg -v error -y -f lavfi -i "color=c=0x0b0f14:s=1920x1080:d=1" -frames:v 1 \
  -vf "drawtext=fontfile=$FONT:textfile=t1.txt:fontsize=120:fontcolor=0xe8eef6:x=(w-text_w)/2:y=300,\
drawtext=fontfile=$FONT2:textfile=t2.txt:fontsize=44:fontcolor=0x93a5bb:x=(w-text_w)/2:y=470,\
drawtext=fontfile=$FONT:textfile=t3.txt:fontsize=52:fontcolor=0x8df5c3:x=(w-text_w)/2:y=580,\
drawtext=fontfile=$FONT2:textfile=t4.txt:fontsize=40:fontcolor=0x9fc1ff:x=(w-text_w)/2:y=700,\
drawtext=fontfile=$FONT2:textfile=t5.txt:fontsize=40:fontcolor=0x9fc1ff:x=(w-text_w)/2:y=770" \
  scene5.png

cap() { printf '%s' "$1" > cap.txt; echo "drawtext=fontfile=$FONT:textfile=cap.txt:fontsize=40:fontcolor=white:box=1:boxcolor=0x000000aa:boxborderw=14:x=(w-text_w)/2:y=h-110"; }

# 4) per-scene segments with slow zoom + caption
declare -A CAP=(
  [1]="Live CoinGecko data - 200 Solana tokens scored"
  [2]="Agent briefs from each token's own numbers"
  [3]="Solana wallet watch - balances, holdings, activity"
  [4]="Every decision logged with its reason"
  [5]=""
)
for s in 1 2 3 4 5; do
  D=$(dur seg${s}.mp3)
  TOTAL=$(python3 -c "print(f'{$D + 0.8:.2f}')")
  FRAMES=$(python3 -c "print(int(($D + 0.8) * 30))")
  VF="scale=2400:1350,zoompan=z='min(zoom+0.0005,1.07)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${FRAMES}:s=1920x1080:fps=30"
  if [ -n "${CAP[$s]}" ]; then VF="$VF,$(cap "${CAP[$s]}")"; fi
  VF="$VF,fade=t=in:st=0:d=0.3,fade=t=out:st=$(python3 -c "print(f'{$D + 0.5:.2f}')"):d=0.3"
  ffmpeg -v error -y -loop 1 -i scene${s}.png -i seg${s}.mp3 \
    -vf "$VF" -af "apad=pad_dur=0.8" -t "$TOTAL" \
    -c:v libx264 -pix_fmt yuv420p -r 30 -c:a aac -b:a 160k part${s}.mp4
  echo "part${s}: ${TOTAL}s"
done

# 5) concat
printf "file 'part1.mp4'\nfile 'part2.mp4'\nfile 'part3.mp4'\nfile 'part4.mp4'\nfile 'part5.mp4'\n" > list.txt
ffmpeg -v error -y -f concat -safe 0 -i list.txt -c copy radaragent-demo.mp4
echo "TOTAL: $(dur radaragent-demo.mp4)s"
ls -la radaragent-demo.mp4
