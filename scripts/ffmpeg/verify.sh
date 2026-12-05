#!/usr/bin/env bash
#
# Checks a bundled macOS ffmpeg/ffprobe pair (D-012).
#
#   scripts/ffmpeg/verify.sh <dir containing ffmpeg and ffprobe> [arm64|x86_64]
#
# Static checks (always): only /usr/lib and /System libraries are linked.
# Runtime checks (when the binary can run here): the build is LGPL (no --enable-gpl,
# --enable-nonfree, no GPL/non-free library), and every filter, encoder, decoder, demuxer and
# muxer VeroClip needs is present. Exits non-zero on the first failed requirement.

set -euo pipefail

DIR="${1:?usage: verify.sh <dir> [arch]}"
ARCH="${2:-$(uname -m)}"
FFMPEG="$DIR/ffmpeg"
FFPROBE="$DIR/ffprobe"

fail() { printf 'verify: FAIL: %s\n' "$*" >&2; exit 1; }
note() { printf 'verify: %s\n' "$*"; }

[[ -x "$FFMPEG" && -x "$FFPROBE" ]] || fail "ffmpeg and ffprobe not found in $DIR"

# --- Static: linked libraries -----------------------------------------------------------
for bin in "$FFMPEG" "$FFPROBE"; do
  bad="$(otool -L "$bin" | tail -n +2 | awk '{print $1}' | grep -Ev '^(/usr/lib/|/System/)' || true)"
  [[ -z "$bad" ]] || fail "$(basename "$bin") links against non-system libraries: $bad"
done
note "ok: otool -L shows only /usr/lib and /System libraries"

# --- Runtime ----------------------------------------------------------------------------
RUN=()
NATIVE="$(uname -m)"
[[ "$NATIVE" == "aarch64" ]] && NATIVE=arm64
if [[ "$ARCH" != "$NATIVE" ]]; then RUN=(arch "-$ARCH"); fi
if ! ${RUN[@]+"${RUN[@]}"} "$FFMPEG" -version >/dev/null 2>&1; then
  note "WARNING: cannot run the $ARCH binary on this machine (Rosetta missing?); runtime checks skipped"
  exit 0
fi

ff() { ${RUN[@]+"${RUN[@]}"} "$FFMPEG" -hide_banner "$@" 2>&1; }

CONF="$(ff -buildconf)"
LICENSE="$(ff -L | tr '\n' ' ' | tr -s ' ')"
if grep -Eq -- '--enable-(gpl|nonfree)' <<<"$CONF"; then fail "configuration contains --enable-gpl or --enable-nonfree"; fi
if grep -Eq -- '--enable-lib(x264|x265|xvid|fdk[-_]aac|xavs2?|davs2|rubberband|vidstab|zimg|postproc|frei0r|cdio|smbclient|aribb24)' <<<"$CONF"; then
  fail "configuration enables a GPL or non-free library"
fi
grep -q 'GNU Lesser General Public License' <<<"$LICENSE" || fail "ffmpeg -L does not report the LGPL"
note "ok: LGPL build (no --enable-gpl / --enable-nonfree)"

FILTERS="$(ff -filters)"
ENCODERS="$(ff -encoders)"
DECODERS="$(ff -decoders)"
DEMUXERS="$(ff -demuxers)"
MUXERS="$(ff -muxers)"
PROTOCOLS="$(ff -protocols)"

# listed <listing> <name>: the name is the first word after the flags; demuxer/muxer entries
# can be comma lists ("matroska,webm").
listed() {
  awk -v want="$2" '
    /^ +[A-Za-z.|]+ +[^ ]+/ {
      # Devices have an extra "d" flag column ("D d lavfi").
      n = split(($2 == "d") ? $3 : $2, names, ",")
      for (i = 1; i <= n; i++) if (names[i] == want) { found = 1 }
    }
    END { exit found ? 0 : 1 }' <<<"$1"
}
require() { # label listing names...
  local label="$1" listing="$2"; shift 2
  local missing=()
  local n
  for n in "$@"; do listed "$listing" "$n" || missing+=("$n"); done
  [[ ${#missing[@]} -eq 0 ]] || fail "missing $label: ${missing[*]}"
  note "ok: $# $label present"
}

# Note: boxblur, cropdetect, eq, hqdn3d, mpdecimate, blackframe and friends are GPL-only in
# ffmpeg's own source (configure: *_filter_deps="gpl"), so they cannot exist in this build.
# Use gblur/avgblur, a plain crop with our own detection, colorbalance/curves, etc.
require filters "$FILTERS" subtitles ass scale crop gblur avgblur overlay vstack hstack split concat \
  trim atrim setpts asetpts afade aresample select scdet fps format pad drawbox showwavespic \
  loudnorm volume amix drawtext
require encoders "$ENCODERS" h264_videotoolbox hevc_videotoolbox aac png mjpeg pcm_s16le
require decoders "$DECODERS" h264 hevc vp8 vp9 av1 libdav1d prores mpeg4 mjpeg aac mp3 opus vorbis \
  flac pcm_s16le pcm_s24le ac3 eac3 png
require demuxers "$DEMUXERS" mov matroska webm mpegts avi flv mp3 ogg wav flac aac ac3 eac3 image2 \
  concat lavfi
require muxers "$MUXERS" mp4 mov image2 wav null
# Every export tags BT.709 with this bitstream filter (apps/desktop/src/main/render/plan.ts).
grep -qx h264_metadata <<<"$(ff -bsfs)" || fail "missing bitstream filter: h264_metadata"
note "ok: bitstream filter h264_metadata present"
for proto in file pipe; do
  grep -Eq "^ +$proto\$" <<<"$PROTOCOLS" || fail "missing protocol: $proto"
done
note "ok: protocols file, pipe present"

# No encoder from a GPL or non-free library may be present at all.
if listed "$ENCODERS" libx264 || listed "$ENCODERS" libx265 || listed "$ENCODERS" libfdk_aac || listed "$ENCODERS" libxvid; then
  fail "a GPL or non-free encoder is present"
fi
note "ok: no GPL or non-free encoder (libx264, libx265, libfdk_aac, libxvid)"

# The probe must run too.
${RUN[@]+"${RUN[@]}"} "$FFPROBE" -hide_banner -version >/dev/null 2>&1 || fail "ffprobe does not run"
note "all checks passed"
