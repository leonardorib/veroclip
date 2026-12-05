#!/usr/bin/env bash
#
# Builds the LGPL ffmpeg + ffprobe that VeroClip bundles on macOS (D-012).
#
#   scripts/ffmpeg/build-macos.sh [arm64|x86_64] [--force]
#
# - Everything is built from pinned source tarballs, each checked against a sha256.
# - ffmpeg is configured WITHOUT --enable-gpl and WITHOUT --enable-nonfree. No libx264,
#   libx265, libfdk_aac or any other GPL / non-free component.
# - The external libraries (libass, freetype, fribidi, harfbuzz, dav1d) are linked
#   statically, so the final binaries depend only on /usr/lib and /System.
# - Idempotent: every component has a stamp (version + checksum + flags + arch). Re-running
#   skips what is already built. --force (or VEROCLIP_FFMPEG_FORCE=1) rebuilds everything.
#
# Environment:
#   VEROCLIP_FFMPEG_ARCH         arm64 (default) or x86_64
#   VEROCLIP_FFMPEG_BUILD_DIR    cache dir (default ~/Library/Caches/veroclip-ffmpeg-build)
#   VEROCLIP_FFMPEG_JOBS         parallel jobs (default: number of CPUs)
#   VEROCLIP_MACOS_MIN           deployment target (default 12.0)
#   VEROCLIP_NO_BREW_INSTALL=1   do not try to `brew install` missing build tools
#
# Output (git-ignored): apps/desktop/resources/bin/darwin-<arch>/{ffmpeg,ffprobe,BUILDINFO.txt,licenses/}
# where <arch> follows Node's process.arch and electron-builder's ${arch}: arm64 or x64
# (the Intel build is compiled with the compiler's name for it, x86_64, but lands in darwin-x64).
#
# Building x86_64 on an Apple Silicon Mac is a cross-compile (clang -arch x86_64). On an Intel
# runner it is a native build. The result is checked by scripts/ffmpeg/verify.sh (run through
# Rosetta when cross-compiled; skipped with a warning if Rosetta is not installed).

set -euo pipefail

# ---------------------------------------------------------------------------------------
# Pinned sources (all checked against the sha256 below; sha256 values were computed on
# 2026-11-08 and cross-checked against the upstream's published checksum / GitHub release
# digest / GPG signature where one exists, see plans/research/ffmpeg-builds.md).
# ---------------------------------------------------------------------------------------
FFMPEG_VERSION=8.1.3
FFMPEG_URL="https://ffmpeg.org/releases/ffmpeg-${FFMPEG_VERSION}.tar.xz"
FFMPEG_SHA256=7138d28c96d9d3e3af4ee3d8cad72741f8ffb40da90c1112235dea3ecd3178a3

FREETYPE_VERSION=2.14.3
FREETYPE_URL="https://download.savannah.gnu.org/releases/freetype/freetype-${FREETYPE_VERSION}.tar.xz"
FREETYPE_SHA256=36bc4f1cc413335368ee656c42afca65c5a3987e8768cc28cf11ba775e785a5f

FRIBIDI_VERSION=1.0.17
FRIBIDI_URL="https://github.com/fribidi/fribidi/releases/download/v${FRIBIDI_VERSION}/fribidi-${FRIBIDI_VERSION}.tar.xz"
FRIBIDI_SHA256=6949dcde27d41cebad1fd741fcafc36d55a1020d2d872d4a6eb3914caabbada2

HARFBUZZ_VERSION=15.0.0
HARFBUZZ_URL="https://github.com/harfbuzz/harfbuzz/releases/download/${HARFBUZZ_VERSION}/harfbuzz-${HARFBUZZ_VERSION}.tar.xz"
HARFBUZZ_SHA256=968536e9abd782f07f7954044c0c4020199fcdd39b41d221ec42d2a3be4a44df

LIBASS_VERSION=0.17.5
LIBASS_URL="https://github.com/libass/libass/releases/download/${LIBASS_VERSION}/libass-${LIBASS_VERSION}.tar.xz"
LIBASS_SHA256=2dca25c0e0c837ddf00b52011b3f82cac1e4ddd3ad018227806b0c2288864acc

DAV1D_VERSION=1.5.4
DAV1D_URL="https://downloads.videolan.org/pub/videolan/dav1d/${DAV1D_VERSION}/dav1d-${DAV1D_VERSION}.tar.xz"
DAV1D_SHA256=686616b7c69eb88d44459391ab25cac13b6647a3b288835c5784e71c1514a5c5

# ---------------------------------------------------------------------------------------
# Arguments and paths
# ---------------------------------------------------------------------------------------
ARCH="${VEROCLIP_FFMPEG_ARCH:-arm64}"
FORCE="${VEROCLIP_FFMPEG_FORCE:-0}"
for arg in "$@"; do
  case "$arg" in
    arm64|x86_64) ARCH="$arg" ;;
    --force) FORCE=1 ;;
    -h|--help) sed -n '2,31p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown argument: $arg (expected arm64, x86_64 or --force)" >&2; exit 2 ;;
  esac
done
case "$ARCH" in arm64|x86_64) ;; *) echo "Unsupported arch: $ARCH" >&2; exit 2 ;; esac

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "build-macos.sh only runs on macOS." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BUILD_ROOT="${VEROCLIP_FFMPEG_BUILD_DIR:-$HOME/Library/Caches/veroclip-ffmpeg-build}"
# Output folder name = Node's process.platform-process.arch (also electron-builder's ${platform}-${arch}).
case "$ARCH" in
  arm64) NODE_ARCH=arm64 ;;
  x86_64) NODE_ARCH=x64 ;;
esac
OUT_DIR="$REPO_ROOT/apps/desktop/resources/bin/darwin-$NODE_ARCH"
JOBS="${VEROCLIP_FFMPEG_JOBS:-$(sysctl -n hw.ncpu)}"
MACOS_MIN="${VEROCLIP_MACOS_MIN:-12.0}"

SRC_DIR="$BUILD_ROOT/src"
WORK="$BUILD_ROOT/$ARCH/work"
PREFIX="$BUILD_ROOT/$ARCH/prefix"
STAMPS="$BUILD_ROOT/$ARCH/stamps"
LOGS="$BUILD_ROOT/$ARCH/logs"

NATIVE_ARCH="$(uname -m)"
[[ "$NATIVE_ARCH" == "aarch64" ]] && NATIVE_ARCH=arm64
CROSS=0
[[ "$ARCH" != "$NATIVE_ARCH" ]] && CROSS=1

case "$ARCH" in
  arm64) HOST_TRIPLE=aarch64-apple-darwin ;;
  x86_64) HOST_TRIPLE=x86_64-apple-darwin ;;
esac

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------------------
# Build tools
# ---------------------------------------------------------------------------------------
ensure_tool() {
  local tool="$1" formula="${2:-$1}"
  command -v "$tool" >/dev/null 2>&1 && return 0
  if [[ "${VEROCLIP_NO_BREW_INSTALL:-0}" != "1" ]] && command -v brew >/dev/null 2>&1; then
    log "Installing missing build tool with Homebrew: $formula"
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install "$formula"
    command -v "$tool" >/dev/null 2>&1 && return 0
  fi
  die "missing build tool '$tool' (brew install $formula)"
}

ensure_tool clang
ensure_tool curl
ensure_tool shasum
ensure_tool xz
ensure_tool make
ensure_tool codesign
ensure_tool otool
ensure_tool pkg-config pkgconf
ensure_tool meson
ensure_tool ninja
ensure_tool nasm

# A clean, predictable environment. Nothing from Homebrew may leak into the binaries:
# PKG_CONFIG_LIBDIR replaces pkg-config's default search path (which includes
# /opt/homebrew), and ffmpeg is configured with --disable-autodetect.
unset CFLAGS CXXFLAGS CPPFLAGS LDFLAGS LIBRARY_PATH CPATH C_INCLUDE_PATH PKG_CONFIG_PATH \
      DYLD_LIBRARY_PATH DYLD_FALLBACK_LIBRARY_PATH SDKROOT || true
export MACOSX_DEPLOYMENT_TARGET="$MACOS_MIN"
export PKG_CONFIG_LIBDIR="$PREFIX/lib/pkgconfig"
export PKG_CONFIG_SYSROOT_DIR=""

ARCH_FLAGS="-arch $ARCH -mmacosx-version-min=$MACOS_MIN"
export CC="clang -arch $ARCH"
export CXX="clang++ -arch $ARCH"
export CFLAGS="-O2 -mmacosx-version-min=$MACOS_MIN"
export CXXFLAGS="-O2 -mmacosx-version-min=$MACOS_MIN"
export LDFLAGS="-mmacosx-version-min=$MACOS_MIN"

mkdir -p "$SRC_DIR" "$WORK" "$PREFIX" "$STAMPS" "$LOGS"

# ---------------------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------------------
sha256_of() { shasum -a 256 "$1" | awk '{print $1}'; }

fetch() { # name version url sha256 -> prints nothing, leaves $SRC_DIR/<file>
  local url="$3" sha="$4" file
  file="$SRC_DIR/$(basename "$url")"
  if [[ -f "$file" && "$(sha256_of "$file")" == "$sha" ]]; then return 0; fi
  log "Downloading $(basename "$url")"
  rm -f "$file" "$file.part"
  curl -fL --retry 3 --retry-delay 2 -sS -o "$file.part" "$url"
  local got
  got="$(sha256_of "$file.part")"
  if [[ "$got" != "$sha" ]]; then
    rm -f "$file.part"
    die "sha256 mismatch for $(basename "$url"): expected $sha, got $got"
  fi
  mv "$file.part" "$file"
}

src_file() { echo "$SRC_DIR/$(basename "$1")"; }

# run_logged <log name> <command...>: runs quietly, shows the tail of the log on failure.
run_logged() {
  local name="$1"; shift
  local logfile="$LOGS/$name.log"
  if ! "$@" >"$logfile" 2>&1; then
    echo "---- last lines of $logfile ----" >&2
    tail -n 60 "$logfile" >&2
    die "step '$name' failed (full log: $logfile)"
  fi
}

stamp_key() { # name version sha flags...
  printf '%s\n' "$@" "$ARCH" "$MACOS_MIN" "$(cat "$STAMPS/.deps-key" 2>/dev/null || true)" |
    shasum -a 256 | cut -c1-16
}
stamp_ok() { [[ "$FORCE" != "1" && -f "$STAMPS/$1.stamp" && "$(cat "$STAMPS/$1.stamp")" == "$2" ]]; }
stamp_write() { printf '%s' "$2" >"$STAMPS/$1.stamp"; }

# Each dependency's key feeds the next one (see advance_chain): a changed dependency
# invalidates everything built after it, and ffmpeg last.

extract() { # name url -> $WORK/<name> (fresh)
  rm -rf "${WORK:?}/$1"
  mkdir -p "$WORK/$1"
  tar -xf "$(src_file "$2")" -C "$WORK/$1" --strip-components=1
}

# Note: macOS ships bash 3.2, where expanding an empty array fails under `set -u`; hence the
# ${arr[@]+"${arr[@]}"} idiom for arrays that can be empty.
autotools_host_args=()
if [[ "$CROSS" == "1" ]]; then autotools_host_args=("--host=$HOST_TRIPLE"); fi

# Meson cross file (always written; harmless for native builds, required for cross).
MESON_CROSS="$BUILD_ROOT/$ARCH/meson-cross.ini"
write_meson_cross() {
  local cpu_family="$ARCH"
  cat >"$MESON_CROSS" <<EOF
[binaries]
c = ['clang', '-arch', '$ARCH']
cpp = ['clang++', '-arch', '$ARCH']
ar = 'ar'
strip = 'strip'
pkg-config = 'pkg-config'

[host_machine]
system = 'darwin'
subsystem = 'macos'
kernel = 'xnu'
cpu_family = '$cpu_family'
cpu = '$ARCH'
endian = 'little'

[built-in options]
c_args = ['-mmacosx-version-min=$MACOS_MIN']
cpp_args = ['-mmacosx-version-min=$MACOS_MIN']
c_link_args = ['-mmacosx-version-min=$MACOS_MIN']
cpp_link_args = ['-mmacosx-version-min=$MACOS_MIN']
EOF
}
write_meson_cross

MESON_CROSS_ARGS=()
if [[ "$CROSS" == "1" ]]; then MESON_CROSS_ARGS=(--cross-file "$MESON_CROSS"); fi

: >"$STAMPS/.deps-key"

# ---------------------------------------------------------------------------------------
# Sources
# ---------------------------------------------------------------------------------------
log "Checking sources (sha256)"
fetch ffmpeg "$FFMPEG_VERSION" "$FFMPEG_URL" "$FFMPEG_SHA256"
fetch freetype "$FREETYPE_VERSION" "$FREETYPE_URL" "$FREETYPE_SHA256"
fetch fribidi "$FRIBIDI_VERSION" "$FRIBIDI_URL" "$FRIBIDI_SHA256"
fetch harfbuzz "$HARFBUZZ_VERSION" "$HARFBUZZ_URL" "$HARFBUZZ_SHA256"
fetch libass "$LIBASS_VERSION" "$LIBASS_URL" "$LIBASS_SHA256"
fetch dav1d "$DAV1D_VERSION" "$DAV1D_URL" "$DAV1D_SHA256"

# ---------------------------------------------------------------------------------------
# Dependencies
# ---------------------------------------------------------------------------------------
advance_chain() { printf '%s' "$1" >>"$STAMPS/.deps-key"; }

build_freetype() {
  # No zlib/bzip2/png/brotli/harfbuzz: we only render TTF/OTF fonts. The color-bitmap and
  # WOFF paths are not needed, and fewer optional libraries means fewer things to ship.
  local flags=(--disable-shared --enable-static --with-zlib=no --with-bzip2=no --with-png=no
               --with-brotli=no --with-harfbuzz=no)
  local key; key="$(stamp_key freetype "$FREETYPE_VERSION" "$FREETYPE_SHA256" "${flags[*]}")"
  if stamp_ok freetype "$key"; then log "freetype $FREETYPE_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building freetype $FREETYPE_VERSION"
  extract freetype "$FREETYPE_URL"
  (
    cd "$WORK/freetype"
    run_logged freetype-configure ./configure --prefix="$PREFIX" ${autotools_host_args[@]+"${autotools_host_args[@]}"} "${flags[@]}" CC_BUILD=cc
    run_logged freetype-make make -j"$JOBS"
    run_logged freetype-install make install
  )
  stamp_write freetype "$key"; advance_chain "$key"
}

build_fribidi() {
  local flags=(-Ddefault_library=static -Dbin=false -Ddocs=false -Dtests=false -Ddeprecated=false)
  local key; key="$(stamp_key fribidi "$FRIBIDI_VERSION" "$FRIBIDI_SHA256" "${flags[*]}")"
  if stamp_ok fribidi "$key"; then log "fribidi $FRIBIDI_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building fribidi $FRIBIDI_VERSION"
  extract fribidi "$FRIBIDI_URL"
  (
    cd "$WORK/fribidi"
    run_logged fribidi-setup meson setup _build --prefix="$PREFIX" --libdir=lib --buildtype=release \
      ${MESON_CROSS_ARGS[@]+"${MESON_CROSS_ARGS[@]}"} "${flags[@]}"
    run_logged fribidi-compile meson compile -C _build -j "$JOBS"
    run_logged fribidi-install meson install -C _build
  )
  stamp_write fribidi "$key"; advance_chain "$key"
}

build_harfbuzz() {
  # Only the shaper. The new raster/vector/gpu/subset modules and every optional backend are
  # off. FreeType support (hb-ft.h) stays on because ffmpeg's drawtext filter needs it.
  local flags=(-Ddefault_library=static -Dglib=disabled -Dgobject=disabled -Dcairo=disabled
               -Dchafa=disabled -Dpng=disabled -Dzlib=disabled -Dicu=disabled -Dfreetype=enabled
               -Dgraphite=disabled -Dgraphite2=disabled -Dcoretext=disabled -Draster=disabled
               -Dvector=disabled -Dgpu=disabled -Dgpu_demo=disabled -Dsubset=disabled
               -Dtests=disabled -Dintrospection=disabled -Ddocs=disabled -Dutilities=disabled
               -Dbenchmark=disabled)
  local key; key="$(stamp_key harfbuzz "$HARFBUZZ_VERSION" "$HARFBUZZ_SHA256" "${flags[*]}")"
  if stamp_ok harfbuzz "$key"; then log "harfbuzz $HARFBUZZ_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building harfbuzz $HARFBUZZ_VERSION"
  extract harfbuzz "$HARFBUZZ_URL"
  (
    cd "$WORK/harfbuzz"
    run_logged harfbuzz-setup meson setup _build --prefix="$PREFIX" --libdir=lib --buildtype=release \
      ${MESON_CROSS_ARGS[@]+"${MESON_CROSS_ARGS[@]}"} "${flags[@]}"
    run_logged harfbuzz-compile meson compile -C _build -j "$JOBS"
    run_logged harfbuzz-install meson install -C _build
  )
  stamp_write harfbuzz "$key"; advance_chain "$key"
}

build_libass() {
  # No fontconfig: VeroClip always passes fontsdir= with the bundled fonts. Core Text stays on
  # (it is a system framework) so a glyph missing from the bundled font can still fall back
  # to a system font. No libunibreak (we control caption line breaks ourselves).
  local flags=(--disable-shared --enable-static --disable-fontconfig --disable-libunibreak
               --disable-test --disable-profile --disable-compare --disable-fuzz)
  local key; key="$(stamp_key libass "$LIBASS_VERSION" "$LIBASS_SHA256" "${flags[*]}")"
  if stamp_ok libass "$key"; then log "libass $LIBASS_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building libass $LIBASS_VERSION"
  extract libass "$LIBASS_URL"
  (
    cd "$WORK/libass"
    run_logged libass-configure ./configure --prefix="$PREFIX" ${autotools_host_args[@]+"${autotools_host_args[@]}"} "${flags[@]}"
    run_logged libass-make make -j"$JOBS"
    run_logged libass-install make install
  )
  stamp_write libass "$key"; advance_chain "$key"
}

build_dav1d() {
  local flags=(-Ddefault_library=static -Denable_tools=false -Denable_tests=false
               -Denable_examples=false -Denable_docs=false -Dxxhash_muxer=disabled)
  local key; key="$(stamp_key dav1d "$DAV1D_VERSION" "$DAV1D_SHA256" "${flags[*]}")"
  if stamp_ok dav1d "$key"; then log "dav1d $DAV1D_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building dav1d $DAV1D_VERSION"
  extract dav1d "$DAV1D_URL"
  (
    cd "$WORK/dav1d"
    run_logged dav1d-setup meson setup _build --prefix="$PREFIX" --libdir=lib --buildtype=release \
      ${MESON_CROSS_ARGS[@]+"${MESON_CROSS_ARGS[@]}"} "${flags[@]}"
    run_logged dav1d-compile meson compile -C _build -j "$JOBS"
    run_logged dav1d-install meson install -C _build
  )
  stamp_write dav1d "$key"; advance_chain "$key"
}

build_freetype
build_fribidi
build_harfbuzz
build_libass
build_dav1d

# ---------------------------------------------------------------------------------------
# ffmpeg
# ---------------------------------------------------------------------------------------
# LGPL: no --enable-gpl, no --enable-nonfree, no --enable-version3. Do not add any of the
# GPL or non-free libraries (libx264, libx265, libxvid, libfdk-aac, ...): a unit test in the
# app also fails if such an encoder shows up in the ffmpeg arguments we build.
# The configure line is baked into the binary (ffmpeg -version, -buildconf), so it must not
# contain this machine's paths: library flags come from pkg-config (PKG_CONFIG_LIBDIR), and
# nothing is ever installed with `make install`.
FFMPEG_CONFIGURE_ARGS=(
  --prefix=/usr/local
  --arch="$ARCH"
  --target-os=darwin
  --cc="clang"
  --pkg-config=pkg-config
  --pkg-config-flags=--static
  --extra-cflags="$ARCH_FLAGS"
  --extra-ldflags="$ARCH_FLAGS"
  --enable-static --disable-shared
  --disable-autodetect
  --disable-debug
  --disable-doc
  --disable-ffplay
  --enable-ffmpeg --enable-ffprobe
  --disable-indevs --disable-outdevs --enable-indev=lavfi
  --disable-network
  --enable-libass
  --enable-libfreetype --enable-libharfbuzz --enable-libfribidi
  --enable-libdav1d
  --enable-videotoolbox
  --enable-audiotoolbox
  --enable-zlib --enable-bzlib --enable-iconv
)
if [[ "$CROSS" == "1" ]]; then FFMPEG_CONFIGURE_ARGS+=(--enable-cross-compile); fi

FFMPEG_KEY="$(stamp_key ffmpeg "$FFMPEG_VERSION" "$FFMPEG_SHA256" "${FFMPEG_CONFIGURE_ARGS[*]}")"
FFMPEG_BUILD="$WORK/ffmpeg"

if stamp_ok ffmpeg "$FFMPEG_KEY" && [[ -x "$FFMPEG_BUILD/ffmpeg" && -x "$FFMPEG_BUILD/ffprobe" ]]; then
  log "ffmpeg $FFMPEG_VERSION: up to date"
else
  log "Building ffmpeg $FFMPEG_VERSION"
  extract ffmpeg "$FFMPEG_URL"
  (
    cd "$FFMPEG_BUILD"
    run_logged ffmpeg-configure ./configure "${FFMPEG_CONFIGURE_ARGS[@]}"
    run_logged ffmpeg-make make -j"$JOBS" ffmpeg ffprobe
  )
  stamp_write ffmpeg "$FFMPEG_KEY"
fi

# ---------------------------------------------------------------------------------------
# Install: strip, ad-hoc sign, licenses, BUILDINFO
# ---------------------------------------------------------------------------------------
log "Installing into $OUT_DIR"
mkdir -p "$OUT_DIR/licenses"
for bin in ffmpeg ffprobe; do
  cp -f "$FFMPEG_BUILD/$bin" "$OUT_DIR/$bin.tmp"
  strip -x "$OUT_DIR/$bin.tmp"
  # Ad-hoc signature so the binaries run on Apple Silicon. The release build re-signs every
  # bundled executable with the Developer ID (PLAN.md section 6).
  codesign -s - -f "$OUT_DIR/$bin.tmp"
  mv -f "$OUT_DIR/$bin.tmp" "$OUT_DIR/$bin"
  chmod 755 "$OUT_DIR/$bin"
done

# License texts of what is inside the binaries, for the About/Licenses screen.
copy_license() { # name <file in tarball>...
  local name="$1"; shift
  local f
  for f in "$@"; do
    [[ -f "$WORK/$name/$f" ]] && cp -f "$WORK/$name/$f" "$OUT_DIR/licenses/$name-$f"
  done
}
copy_license ffmpeg COPYING.LGPLv2.1 COPYING.LGPLv3 LICENSE.md
copy_license libass COPYING
copy_license fribidi COPYING
copy_license harfbuzz COPYING
copy_license dav1d COPYING
# freetype is dual-licensed (FTL or GPLv2); we use it under the FreeType License (BSD-style,
# requires crediting "the FreeType Project" in the documentation: About/Licenses screen).
[[ -f "$WORK/freetype/docs/FTL.TXT" ]] && cp -f "$WORK/freetype/docs/FTL.TXT" "$OUT_DIR/licenses/freetype-FTL.TXT"

# ---------------------------------------------------------------------------------------
# Verify (cheap, and it catches a GPL or dynamically linked build before it ships)
# ---------------------------------------------------------------------------------------
"$SCRIPT_DIR/verify.sh" "$OUT_DIR" "$ARCH"

# BUILDINFO.txt (after verification, so a failing build never leaves a "good" record).
{
  echo "VeroClip ffmpeg build (LGPL, D-012)"
  echo "Built:        $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "Target:       darwin-$NODE_ARCH, compiled for $ARCH (deployment target macOS $MACOS_MIN)"
  echo "Build host:   $(sw_vers -productName) $(sw_vers -productVersion) $(uname -m)$([[ "$CROSS" == "1" ]] && echo ' (cross-compiled)')"
  echo "Compiler:     $(clang --version | head -1)"
  echo "Script:       scripts/ffmpeg/build-macos.sh (sha256 $(sha256_of "$0"))"
  echo
  echo "Sources (sha256 checked):"
  echo "  ffmpeg    $FFMPEG_VERSION   $FFMPEG_URL   $FFMPEG_SHA256"
  echo "  libass    $LIBASS_VERSION   $LIBASS_URL   $LIBASS_SHA256"
  echo "  freetype  $FREETYPE_VERSION   $FREETYPE_URL   $FREETYPE_SHA256"
  echo "  fribidi   $FRIBIDI_VERSION   $FRIBIDI_URL   $FRIBIDI_SHA256"
  echo "  harfbuzz  $HARFBUZZ_VERSION   $HARFBUZZ_URL   $HARFBUZZ_SHA256"
  echo "  dav1d     $DAV1D_VERSION   $DAV1D_URL   $DAV1D_SHA256"
  echo
  echo "ffmpeg configure line:"
  echo "  ./configure $(printf '%q ' "${FFMPEG_CONFIGURE_ARGS[@]}")"
  echo
  echo "Binaries (sha256 after strip and ad-hoc signing):"
  echo "  ffmpeg   $(sha256_of "$OUT_DIR/ffmpeg")   $(stat -f%z "$OUT_DIR/ffmpeg") bytes"
  echo "  ffprobe  $(sha256_of "$OUT_DIR/ffprobe")   $(stat -f%z "$OUT_DIR/ffprobe") bytes"
} >"$OUT_DIR/BUILDINFO.txt"

log "Done: $OUT_DIR"
ls -l "$OUT_DIR/ffmpeg" "$OUT_DIR/ffprobe"
