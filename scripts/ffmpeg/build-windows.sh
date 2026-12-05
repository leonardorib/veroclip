#!/usr/bin/env bash
#
# Builds the LGPL ffmpeg + ffprobe that VeroClip bundles on Windows x64 (D-012, D-030).
#
#   scripts/ffmpeg/build-windows.sh [--force]
#
# - Cross-compiled with MinGW-w64 on macOS or Linux (CI builds it on Ubuntu; WSL works too).
#   Every input is a pinned source tarball checked against a sha256: no prebuilt ffmpeg.
# - The same LGPL configuration as the macOS build (build-macos.sh): no --enable-gpl,
#   --enable-nonfree or --enable-version3, and no external software video encoder. H.264 and
#   HEVC come from Windows and the graphics card: Media Foundation, NVENC, QSV and AMF.
# - Static executables: ffmpeg.exe and ffprobe.exe import only Windows system DLLs, and not
#   mfplat.dll (ffmpeg loads it when needed, so it still starts on Windows "N" editions).
# - Idempotent: every component has a stamp (version + checksum + flags). Re-running skips what
#   is already built. --force (or VEROCLIP_FFMPEG_FORCE=1) rebuilds everything.
#
# Environment:
#   VEROCLIP_FFMPEG_BUILD_DIR    cache dir (default ~/Library/Caches/veroclip-ffmpeg-build on
#                                macOS, ~/.cache/veroclip-ffmpeg-build elsewhere; shared with
#                                build-macos.sh, so the ffmpeg tarball is downloaded once)
#   VEROCLIP_FFMPEG_JOBS         parallel jobs (default: number of CPUs)
#   VEROCLIP_NO_BREW_INSTALL=1   on macOS, do not `brew install` missing build tools
#
# Build tools: MinGW-w64, meson, ninja, nasm, cmake, pkg-config, make, curl, xz.
#   macOS:  brew install mingw-w64 meson ninja nasm cmake pkgconf
#   Ubuntu: sudo apt-get install mingw-w64 meson ninja-build nasm cmake pkg-config
#
# Output (git-ignored): apps/desktop/resources/bin/win32-x64/
#   ffmpeg.exe, ffprobe.exe, BUILDINFO.txt, licenses/
# The folder is replaced as a whole only after scripts/ffmpeg/verify-windows.mjs passes (it
# reads the binaries; on Windows it also runs them).

set -euo pipefail

# ---------------------------------------------------------------------------------------
# Pinned sources. ffmpeg and the caption/AV1 libraries are the ones build-macos.sh pins
# (same versions, same checksums). The rest was added on 2026-12-02; each sha256 matches the
# digest GitHub lists for the release asset, except libvpl's (a tag archive, which has none).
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

# macOS has a system zlib; Windows doesn't. Needed by the PNG codec and compressed MP4/MKV headers.
ZLIB_VERSION=1.3.2
ZLIB_URL="https://github.com/madler/zlib/releases/download/v${ZLIB_VERSION}/zlib-${ZLIB_VERSION}.tar.xz"
ZLIB_SHA256=d7a0654783a4da529d1bb793b7ad9c3318020af77667bcae35f95d0e42a792f3

# NVENC. Headers only (MIT): ffmpeg loads the driver's DLL at run time. 12.1 keeps older drivers
# working (Windows driver 531.61 or newer); a newer SDK would require newer drivers.
NVCODEC_VERSION=12.1.14.1
NVCODEC_URL="https://github.com/FFmpeg/nv-codec-headers/releases/download/n${NVCODEC_VERSION}/nv-codec-headers-${NVCODEC_VERSION}.tar.gz"
NVCODEC_SHA256=043e46265517855f13bcb98b3a225b2761b2a83983b1645fa1d05876f1c3a781

# AMD AMF. Headers only (MIT): ffmpeg loads the driver's runtime DLL when it's there.
AMF_VERSION=1.5.3
AMF_URL="https://github.com/GPUOpen-LibrariesAndSDKs/AMF/releases/download/v${AMF_VERSION}/AMF-headers-v${AMF_VERSION}.tar.gz"
AMF_SHA256=0f521ad98041f8001147cded4a660127f18b1c27a801a5cd691bda1fa48381be

# Intel QSV through oneVPL's dispatcher (MIT), which finds the driver's runtime at run time.
LIBVPL_VERSION=2.17.0
LIBVPL_URL="https://github.com/intel/libvpl/archive/refs/tags/v${LIBVPL_VERSION}.tar.gz"
LIBVPL_FILE="libvpl-${LIBVPL_VERSION}.tar.gz"
LIBVPL_SHA256=4de3e2faf1e8307fb282e4a43f443191810f6a6b0a484fffa7995ba1c814c6ec

# The license texts of the MinGW-w64 runtime that gets linked into every MinGW executable
# (startup code, and winpthreads for the C++ runtime). Only the texts: the code comes with
# the toolchain.
MINGW_LICENSE_TAG=v14.0.0
MINGW_RUNTIME_LICENSE_URL="https://raw.githubusercontent.com/mingw-w64/mingw-w64/${MINGW_LICENSE_TAG}/COPYING.MinGW-w64-runtime/COPYING.MinGW-w64-runtime.txt"
MINGW_RUNTIME_LICENSE_FILE="mingw-w64-${MINGW_LICENSE_TAG}-COPYING.MinGW-w64-runtime.txt"
MINGW_RUNTIME_LICENSE_SHA256=1db8da07b436c68833c0673ffee3d9fcb2526047f3820b81661865dfedc79a1f
WINPTHREADS_LICENSE_URL="https://raw.githubusercontent.com/mingw-w64/mingw-w64/${MINGW_LICENSE_TAG}/mingw-w64-libraries/winpthreads/COPYING"
WINPTHREADS_LICENSE_FILE="mingw-w64-${MINGW_LICENSE_TAG}-COPYING"
WINPTHREADS_LICENSE_SHA256=63263614cdd29f2f93cba85e992f041b31f9fc7b4033692f31269489a8a1b177

# ---------------------------------------------------------------------------------------
# Arguments, host and paths
# ---------------------------------------------------------------------------------------
FORCE="${VEROCLIP_FFMPEG_FORCE:-0}"
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    -h|--help) sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown argument: $arg (expected --force)" >&2; exit 2 ;;
  esac
done

case "$(uname -s)" in
  Darwin) HOST_OS=macos ;;
  Linux) HOST_OS=linux ;;
  *) echo "build-windows.sh runs on macOS or Linux (including WSL)." >&2; exit 1 ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
if [[ "$HOST_OS" == macos ]]; then
  BUILD_ROOT="${VEROCLIP_FFMPEG_BUILD_DIR:-$HOME/Library/Caches/veroclip-ffmpeg-build}"
  JOBS="${VEROCLIP_FFMPEG_JOBS:-$(sysctl -n hw.ncpu)}"
else
  BUILD_ROOT="${VEROCLIP_FFMPEG_BUILD_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/veroclip-ffmpeg-build}"
  JOBS="${VEROCLIP_FFMPEG_JOBS:-$(nproc)}"
fi
OUT_DIR="$REPO_ROOT/apps/desktop/resources/bin/win32-x64"
STAGE_DIR="$REPO_ROOT/apps/desktop/resources/bin/.win32-x64.staged"

SRC_DIR="$BUILD_ROOT/src"
WORK="$BUILD_ROOT/win64/work"
PREFIX="$BUILD_ROOT/win64/prefix"
STAMPS="$BUILD_ROOT/win64/stamps"
LOGS="$BUILD_ROOT/win64/logs"

TRIPLE=x86_64-w64-mingw32

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }

# ---------------------------------------------------------------------------------------
# Build tools
# ---------------------------------------------------------------------------------------
ensure_tool() {
  local tool="$1" formula="${2:-$1}" apt="${3:-$1}"
  command -v "$tool" >/dev/null 2>&1 && return 0
  if [[ "$HOST_OS" == macos && "${VEROCLIP_NO_BREW_INSTALL:-0}" != "1" ]] && command -v brew >/dev/null 2>&1; then
    log "Installing missing build tool with Homebrew: $formula"
    HOMEBREW_NO_AUTO_UPDATE=1 HOMEBREW_NO_INSTALL_CLEANUP=1 brew install "$formula"
    command -v "$tool" >/dev/null 2>&1 && return 0
  fi
  if [[ "$HOST_OS" == macos ]]; then die "missing build tool '$tool' (brew install $formula)"; fi
  die "missing build tool '$tool' (sudo apt-get install $apt)"
}

ensure_tool "$TRIPLE-gcc" mingw-w64 mingw-w64
ensure_tool curl
ensure_tool xz
ensure_tool make
ensure_tool node node nodejs
ensure_tool pkg-config pkgconf pkg-config
ensure_tool meson
ensure_tool ninja ninja ninja-build
ensure_tool nasm
ensure_tool cmake

# Debian and Ubuntu ship two MinGW-w64 flavors; the posix one has the full C++ threading
# support that libvpl's dispatcher expects. Homebrew's only flavor is posix already.
if command -v "$TRIPLE-gcc-posix" >/dev/null 2>&1; then
  CC_BIN="$TRIPLE-gcc-posix"; CXX_BIN="$TRIPLE-g++-posix"
else
  CC_BIN="$TRIPLE-gcc"; CXX_BIN="$TRIPLE-g++"
fi
command -v "$CXX_BIN" >/dev/null 2>&1 || die "missing $CXX_BIN (the MinGW-w64 C++ compiler)"
THREAD_MODEL="$("$CC_BIN" -v 2>&1 | sed -n 's/^Thread model: //p')"

# A clean, predictable environment: nothing from the host may leak into the binaries.
# PKG_CONFIG_LIBDIR replaces pkg-config's default search path, and ffmpeg is configured with
# --disable-autodetect.
unset CFLAGS CXXFLAGS CPPFLAGS LDFLAGS LIBRARY_PATH CPATH C_INCLUDE_PATH CPLUS_INCLUDE_PATH \
      PKG_CONFIG_PATH DYLD_LIBRARY_PATH DYLD_FALLBACK_LIBRARY_PATH SDKROOT \
      MACOSX_DEPLOYMENT_TARGET || true
export PKG_CONFIG_LIBDIR="$PREFIX/lib/pkgconfig"
export PKG_CONFIG_SYSROOT_DIR=""
export CC="$CC_BIN"
export CXX="$CXX_BIN"
export AR="$TRIPLE-ar"
export RANLIB="$TRIPLE-ranlib"
export STRIP="$TRIPLE-strip"
export WINDRES="$TRIPLE-windres"
export RC="$WINDRES"
export CFLAGS="-O2"
export CXXFLAGS="-O2"

mkdir -p "$SRC_DIR" "$WORK" "$PREFIX/include" "$PREFIX/lib/pkgconfig" "$STAMPS" "$LOGS"

# ---------------------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------------------
sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'; fi
}
sha256_stdin() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum | awk '{print $1}'
  else shasum -a 256 | awk '{print $1}'; fi
}
size_of() { wc -c <"$1" | tr -d ' '; }

fetch() { # url sha256 [file name in $SRC_DIR]
  local url="$1" sha="$2" file
  file="$SRC_DIR/${3:-$(basename "$url")}"
  if [[ -f "$file" && "$(sha256_of "$file")" == "$sha" ]]; then return 0; fi
  log "Downloading $(basename "$file")"
  rm -f "$file" "$file.part"
  curl -fL --retry 3 --retry-delay 2 -sS -o "$file.part" "$url"
  local got
  got="$(sha256_of "$file.part")"
  if [[ "$got" != "$sha" ]]; then
    rm -f "$file.part"
    die "sha256 mismatch for $(basename "$file"): expected $sha, got $got"
  fi
  mv "$file.part" "$file"
}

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

# Each dependency's key feeds the next one (advance_chain): a changed dependency, compiler or
# flag invalidates everything built after it, and ffmpeg last.
stamp_key() {
  printf '%s\n' "$@" "$CC_BIN" "$("$CC_BIN" -dumpversion)" "$(cat "$STAMPS/.deps-key" 2>/dev/null || true)" |
    sha256_stdin | cut -c1-16
}
stamp_ok() { [[ "$FORCE" != "1" && -f "$STAMPS/$1.stamp" && "$(cat "$STAMPS/$1.stamp")" == "$2" ]]; }
stamp_write() { printf '%s' "$2" >"$STAMPS/$1.stamp"; }
advance_chain() { printf '%s' "$1" >>"$STAMPS/.deps-key"; }

extract() { # name file-in-src -> $WORK/<name> (fresh)
  rm -rf "${WORK:?}/$1"
  mkdir -p "$WORK/$1"
  tar -xf "$SRC_DIR/$2" -C "$WORK/$1" --strip-components=1
}

MESON_CROSS="$BUILD_ROOT/win64/meson-cross.ini"
cat >"$MESON_CROSS" <<EOF
[binaries]
c = '$CC_BIN'
cpp = '$CXX_BIN'
ar = '$TRIPLE-ar'
strip = '$TRIPLE-strip'
windres = '$TRIPLE-windres'
pkg-config = 'pkg-config'
nasm = 'nasm'

[host_machine]
system = 'windows'
cpu_family = 'x86_64'
cpu = 'x86_64'
endian = 'little'

[properties]
needs_exe_wrapper = true
EOF

CMAKE_TOOLCHAIN="$BUILD_ROOT/win64/cmake-toolchain.cmake"
cat >"$CMAKE_TOOLCHAIN" <<EOF
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR x86_64)
set(CMAKE_C_COMPILER $CC_BIN)
set(CMAKE_CXX_COMPILER $CXX_BIN)
set(CMAKE_RC_COMPILER $TRIPLE-windres)
set(CMAKE_FIND_ROOT_PATH $PREFIX)
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
EOF

meson_build() { # name flags...
  local name="$1"; shift
  (
    cd "$WORK/$name"
    run_logged "$name-setup" meson setup _build --prefix="$PREFIX" --libdir=lib --buildtype=release \
      --cross-file "$MESON_CROSS" "$@"
    run_logged "$name-compile" meson compile -C _build -j "$JOBS"
    run_logged "$name-install" meson install -C _build
  )
}

: >"$STAMPS/.deps-key"

# ---------------------------------------------------------------------------------------
# Sources
# ---------------------------------------------------------------------------------------
log "Checking sources (sha256)"
fetch "$FFMPEG_URL" "$FFMPEG_SHA256"
fetch "$FREETYPE_URL" "$FREETYPE_SHA256"
fetch "$FRIBIDI_URL" "$FRIBIDI_SHA256"
fetch "$HARFBUZZ_URL" "$HARFBUZZ_SHA256"
fetch "$LIBASS_URL" "$LIBASS_SHA256"
fetch "$DAV1D_URL" "$DAV1D_SHA256"
fetch "$ZLIB_URL" "$ZLIB_SHA256"
fetch "$NVCODEC_URL" "$NVCODEC_SHA256"
fetch "$AMF_URL" "$AMF_SHA256"
fetch "$LIBVPL_URL" "$LIBVPL_SHA256" "$LIBVPL_FILE"
fetch "$MINGW_RUNTIME_LICENSE_URL" "$MINGW_RUNTIME_LICENSE_SHA256" "$MINGW_RUNTIME_LICENSE_FILE"
fetch "$WINPTHREADS_LICENSE_URL" "$WINPTHREADS_LICENSE_SHA256" "$WINPTHREADS_LICENSE_FILE"

# ---------------------------------------------------------------------------------------
# Dependencies (static libraries in $PREFIX)
# ---------------------------------------------------------------------------------------
build_zlib() {
  local key; key="$(stamp_key zlib "$ZLIB_VERSION" "$ZLIB_SHA256")"
  if stamp_ok zlib "$key"; then log "zlib $ZLIB_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building zlib $ZLIB_VERSION"
  extract zlib "$(basename "$ZLIB_URL")"
  (
    cd "$WORK/zlib"
    run_logged zlib-make make -f win32/Makefile.gcc PREFIX="$TRIPLE-" CC="$CC_BIN" \
      AR="$TRIPLE-ar" RC="$TRIPLE-windres" CFLAGS="-O2 -Wall" -j"$JOBS" libz.a
    cp -f zlib.h zconf.h "$PREFIX/include/"
    cp -f libz.a "$PREFIX/lib/"
  )
  # ffmpeg finds zlib through pkg-config first; the win32 makefile writes no .pc file.
  cat >"$PREFIX/lib/pkgconfig/zlib.pc" <<EOF
prefix=$PREFIX
libdir=\${prefix}/lib
includedir=\${prefix}/include

Name: zlib
Description: zlib compression library
Version: $ZLIB_VERSION
Libs: -L\${libdir} -lz
Cflags: -I\${includedir}
EOF
  stamp_write zlib "$key"; advance_chain "$key"
}

build_freetype() {
  # No zlib/bzip2/png/brotli/harfbuzz: we only render TTF/OTF fonts (as on macOS).
  local flags=(--disable-shared --enable-static --with-zlib=no --with-bzip2=no --with-png=no
               --with-brotli=no --with-harfbuzz=no)
  local key; key="$(stamp_key freetype "$FREETYPE_VERSION" "$FREETYPE_SHA256" "${flags[*]}")"
  if stamp_ok freetype "$key"; then log "freetype $FREETYPE_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building freetype $FREETYPE_VERSION"
  extract freetype "$(basename "$FREETYPE_URL")"
  (
    cd "$WORK/freetype"
    run_logged freetype-configure ./configure --prefix="$PREFIX" --host="$TRIPLE" "${flags[@]}" CC_BUILD=cc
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
  extract fribidi "$(basename "$FRIBIDI_URL")"
  meson_build fribidi "${flags[@]}"
  stamp_write fribidi "$key"; advance_chain "$key"
}

build_harfbuzz() {
  # Only the shaper, as on macOS. GDI, DirectWrite and Uniscribe integrations are off too:
  # libass hands HarfBuzz FreeType faces.
  local flags=(-Ddefault_library=static -Dglib=disabled -Dgobject=disabled -Dcairo=disabled
               -Dchafa=disabled -Dpng=disabled -Dzlib=disabled -Dicu=disabled -Dfreetype=enabled
               -Dgraphite=disabled -Dgraphite2=disabled -Dgdi=disabled -Ddirectwrite=disabled
               -Dcoretext=disabled -Draster=disabled -Dvector=disabled -Dgpu=disabled
               -Dgpu_demo=disabled -Dsubset=disabled -Dtests=disabled -Dintrospection=disabled
               -Ddocs=disabled -Dutilities=disabled -Dbenchmark=disabled)
  local key; key="$(stamp_key harfbuzz "$HARFBUZZ_VERSION" "$HARFBUZZ_SHA256" "${flags[*]}")"
  if stamp_ok harfbuzz "$key"; then log "harfbuzz $HARFBUZZ_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building harfbuzz $HARFBUZZ_VERSION"
  extract harfbuzz "$(basename "$HARFBUZZ_URL")"
  meson_build harfbuzz "${flags[@]}"
  stamp_write harfbuzz "$key"; advance_chain "$key"
}

build_libass() {
  # No fontconfig: VeroClip always passes fontsdir= with the bundled fonts. DirectWrite stays
  # on (a system API) so a glyph missing from the bundled font can fall back to a Windows
  # font, as Core Text does on macOS. No libunibreak (we break caption lines ourselves).
  local flags=(--disable-shared --enable-static --disable-fontconfig --disable-libunibreak
               --enable-directwrite --disable-test --disable-profile --disable-compare
               --disable-fuzz)
  local key; key="$(stamp_key libass "$LIBASS_VERSION" "$LIBASS_SHA256" "${flags[*]}")"
  if stamp_ok libass "$key"; then log "libass $LIBASS_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building libass $LIBASS_VERSION"
  extract libass "$(basename "$LIBASS_URL")"
  (
    cd "$WORK/libass"
    run_logged libass-configure ./configure --prefix="$PREFIX" --host="$TRIPLE" "${flags[@]}"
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
  extract dav1d "$(basename "$DAV1D_URL")"
  meson_build dav1d "${flags[@]}"
  stamp_write dav1d "$key"; advance_chain "$key"
}

install_nvcodec_headers() {
  local key; key="$(stamp_key nvcodec "$NVCODEC_VERSION" "$NVCODEC_SHA256")"
  if stamp_ok nvcodec "$key"; then log "nv-codec-headers $NVCODEC_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Installing nv-codec-headers $NVCODEC_VERSION"
  extract nvcodec "$(basename "$NVCODEC_URL")"
  run_logged nvcodec-install make -C "$WORK/nvcodec" PREFIX="$PREFIX" install
  stamp_write nvcodec "$key"; advance_chain "$key"
}

install_amf_headers() {
  local key; key="$(stamp_key amf "$AMF_VERSION" "$AMF_SHA256")"
  if stamp_ok amf "$key"; then log "AMF headers $AMF_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Installing AMF headers $AMF_VERSION"
  extract amf "$(basename "$AMF_URL")"
  rm -rf "$PREFIX/include/AMF"
  cp -R "$WORK/amf/AMF" "$PREFIX/include/AMF"
  stamp_write amf "$key"; advance_chain "$key"
}

build_libvpl() {
  local flags=(-DBUILD_SHARED_LIBS=OFF -DBUILD_TESTS=OFF -DBUILD_EXAMPLES=OFF
               -DINSTALL_EXAMPLES=OFF -DBUILD_EXPERIMENTAL=OFF)
  local key; key="$(stamp_key libvpl "$LIBVPL_VERSION" "$LIBVPL_SHA256" "${flags[*]}")"
  if stamp_ok libvpl "$key"; then log "libvpl $LIBVPL_VERSION: up to date"; advance_chain "$key"; return; fi
  log "Building libvpl $LIBVPL_VERSION"
  extract libvpl "$LIBVPL_FILE"
  (
    cd "$WORK/libvpl"
    run_logged libvpl-configure cmake -S . -B _build -G Ninja \
      -DCMAKE_TOOLCHAIN_FILE="$CMAKE_TOOLCHAIN" -DCMAKE_BUILD_TYPE=Release \
      -DCMAKE_INSTALL_PREFIX="$PREFIX" -DCMAKE_INSTALL_LIBDIR=lib "${flags[@]}"
    run_logged libvpl-build cmake --build _build -j "$JOBS"
    run_logged libvpl-install cmake --install _build
  )
  stamp_write libvpl "$key"; advance_chain "$key"
}

# libvpl's dispatcher is C++, but its static vpl.pc doesn't list the C++ runtime, so
# ffmpeg's link check fails without it. -static links it in (GCC runtime library exception).
fix_vpl_pc() {
  local pc="$PREFIX/lib/pkgconfig/vpl.pc"
  [[ -f "$pc" ]] || die "libvpl did not install vpl.pc"
  grep -q -- '-lstdc++' "$pc" && return 0
  sed 's/^Libs: \(.*\)$/Libs: \1 -lstdc++/' "$pc" >"$pc.tmp" && mv "$pc.tmp" "$pc"
}

build_zlib
build_freetype
build_fribidi
build_harfbuzz
build_libass
build_dav1d
install_nvcodec_headers
install_amf_headers
build_libvpl
fix_vpl_pc

# ---------------------------------------------------------------------------------------
# ffmpeg
# ---------------------------------------------------------------------------------------
# LGPL v2.1+: no --enable-gpl, no --enable-nonfree, no --enable-version3. Only the external
# libraries listed here; verify-windows.mjs fails on any other --enable-lib* flag, so no
# software H.264/HEVC/VVC encoder (OpenH264, Kvazaar, VVenC...) can slip in.
# The configure line is baked into the binary, so it must not contain this machine's paths:
# library flags come from pkg-config, and the AMF headers through CPATH (below).
FFMPEG_CONFIGURE_ARGS=(
  --prefix=/usr/local
  --arch=x86_64
  --target-os=mingw32
  --enable-cross-compile
  --cross-prefix="$TRIPLE-"
  --cc="$CC_BIN"
  --cxx="$CXX_BIN"
  --pkg-config=pkg-config
  --pkg-config-flags=--static
  --extra-ldflags=-static
  --enable-static --disable-shared
  --disable-autodetect
  --disable-debug
  --disable-doc
  --disable-ffplay
  --enable-ffmpeg --enable-ffprobe
  --disable-indevs --disable-outdevs --enable-indev=lavfi
  --disable-network
  --enable-w32threads
  --enable-zlib
  --enable-libass
  --enable-libfreetype --enable-libharfbuzz --enable-libfribidi
  --enable-libdav1d
  --enable-mediafoundation
  --enable-d3d11va --enable-dxva2
  --enable-ffnvcodec --enable-nvenc
  --enable-amf
  --enable-libvpl
)

FFMPEG_KEY="$(stamp_key ffmpeg "$FFMPEG_VERSION" "$FFMPEG_SHA256" "${FFMPEG_CONFIGURE_ARGS[*]}")"
FFMPEG_BUILD="$WORK/ffmpeg"

if stamp_ok ffmpeg "$FFMPEG_KEY" && [[ -f "$FFMPEG_BUILD/ffmpeg.exe" && -f "$FFMPEG_BUILD/ffprobe.exe" ]]; then
  log "ffmpeg $FFMPEG_VERSION: up to date"
else
  log "Building ffmpeg $FFMPEG_VERSION"
  extract ffmpeg "$(basename "$FFMPEG_URL")"
  (
    cd "$FFMPEG_BUILD"
    # The AMF check is a plain header test (no pkg-config): CPATH points the compiler at the
    # prefix without writing the path into the configure line.
    export CPATH="$PREFIX/include"
    run_logged ffmpeg-configure ./configure "${FFMPEG_CONFIGURE_ARGS[@]}"
    # Fail early if a requested feature quietly dropped out (configure keeps going).
    for want in HAVE_W32THREADS CONFIG_ZLIB CONFIG_LIBASS CONFIG_LIBDAV1D CONFIG_MEDIAFOUNDATION \
                CONFIG_NVENC CONFIG_AMF CONFIG_LIBVPL CONFIG_D3D11VA; do
      grep -q "^#define $want 1" config.h || die "ffmpeg's configure left $want off (see $LOGS/ffmpeg-configure.log)"
    done
    run_logged ffmpeg-make make -j"$JOBS" ffmpeg.exe ffprobe.exe
  )
  stamp_write ffmpeg "$FFMPEG_KEY"
fi

# ---------------------------------------------------------------------------------------
# Stage: strip, licenses, verify, BUILDINFO; then replace the output folder as a whole
# ---------------------------------------------------------------------------------------
log "Staging into $STAGE_DIR"
rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/licenses"
for bin in ffmpeg ffprobe; do
  cp -f "$FFMPEG_BUILD/$bin.exe" "$STAGE_DIR/$bin.exe"
  "$TRIPLE-strip" --strip-unneeded "$STAGE_DIR/$bin.exe"
done

# License texts of everything linked into the executables, for the Licenses screen and the
# release's third-party notices.
copy_license() { # name <file in its source tree> [<name in licenses/>]
  [[ -f "$WORK/$1/$2" ]] || die "license file $1/$2 not found"
  cp -f "$WORK/$1/$2" "$STAGE_DIR/licenses/${3:-$1-$(basename "$2")}"
}
copy_license ffmpeg COPYING.LGPLv2.1
copy_license ffmpeg LICENSE.md
copy_license libass COPYING
copy_license fribidi COPYING
copy_license harfbuzz COPYING
copy_license dav1d COPYING
# freetype is dual-licensed (FTL or GPLv2); we use it under the FreeType License (BSD-style,
# it asks for a credit to "the FreeType Project" in the documentation: the Licenses screen).
copy_license freetype docs/FTL.TXT freetype-FTL.TXT
copy_license zlib LICENSE
copy_license libvpl LICENSE
# The NVIDIA and AMD headers carry their MIT notice in a comment, not in a file.
header_notice() { # file -> its leading comment: a /* ... */ block or a run of // lines
  awk '
    NR == 1 && /^\/\*/ { block = 1 }
    block { print; if (/\*\//) exit; next }
    /^\/\// { print; next }
    { exit }' "$1"
}
header_notice "$WORK/nvcodec/include/ffnvcodec/dynlink_loader.h" >"$STAGE_DIR/licenses/nv-codec-headers-LICENSE.txt"
header_notice "$WORK/amf/AMF/core/Version.h" >"$STAGE_DIR/licenses/amf-headers-LICENSE.txt"
for f in nv-codec-headers-LICENSE.txt amf-headers-LICENSE.txt; do
  grep -q "Permission is hereby granted" "$STAGE_DIR/licenses/$f" || die "could not extract the MIT notice into $f"
done
cp -f "$SRC_DIR/$MINGW_RUNTIME_LICENSE_FILE" "$STAGE_DIR/licenses/mingw-w64-runtime-COPYING.txt"
cp -f "$SRC_DIR/$WINPTHREADS_LICENSE_FILE" "$STAGE_DIR/licenses/winpthreads-COPYING.txt"

log "Verifying"
node "$SCRIPT_DIR/verify-windows.mjs" "$STAGE_DIR"

# BUILDINFO.txt (after verification, so a failing build never leaves a "good" record).
{
  echo "VeroClip ffmpeg build for Windows x64 (LGPL v2.1+, D-012, D-030)"
  echo "Built:        $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "Build host:   $(uname -s) $(uname -r) $(uname -m)"
  echo "Compiler:     $("$CC_BIN" --version | head -1) (thread model: ${THREAD_MODEL:-unknown})"
  echo "Script:       scripts/ffmpeg/build-windows.sh (sha256 $(sha256_of "$0"))"
  echo
  echo "Sources (sha256 checked):"
  echo "  ffmpeg            $FFMPEG_VERSION   $FFMPEG_URL   $FFMPEG_SHA256"
  echo "  libass            $LIBASS_VERSION   $LIBASS_URL   $LIBASS_SHA256"
  echo "  freetype          $FREETYPE_VERSION   $FREETYPE_URL   $FREETYPE_SHA256"
  echo "  fribidi           $FRIBIDI_VERSION   $FRIBIDI_URL   $FRIBIDI_SHA256"
  echo "  harfbuzz          $HARFBUZZ_VERSION   $HARFBUZZ_URL   $HARFBUZZ_SHA256"
  echo "  dav1d             $DAV1D_VERSION   $DAV1D_URL   $DAV1D_SHA256"
  echo "  zlib              $ZLIB_VERSION   $ZLIB_URL   $ZLIB_SHA256"
  echo "  nv-codec-headers  $NVCODEC_VERSION   $NVCODEC_URL   $NVCODEC_SHA256"
  echo "  AMF headers       $AMF_VERSION   $AMF_URL   $AMF_SHA256"
  echo "  libvpl            $LIBVPL_VERSION   $LIBVPL_URL   $LIBVPL_SHA256"
  echo "  MinGW-w64 runtime (license texts only)   $MINGW_LICENSE_TAG"
  echo
  echo "ffmpeg configure line:"
  echo "  ./configure $(printf '%q ' "${FFMPEG_CONFIGURE_ARGS[@]}")"
  echo
  echo "Binaries (sha256 after strip):"
  echo "  ffmpeg.exe   $(sha256_of "$STAGE_DIR/ffmpeg.exe")   $(size_of "$STAGE_DIR/ffmpeg.exe") bytes"
  echo "  ffprobe.exe  $(sha256_of "$STAGE_DIR/ffprobe.exe")   $(size_of "$STAGE_DIR/ffprobe.exe") bytes"
} >"$STAGE_DIR/BUILDINFO.txt"

# Replace the whole folder, so nothing from an older build (DLLs of a shared build) remains.
rm -rf "$OUT_DIR"
mv "$STAGE_DIR" "$OUT_DIR"
log "Done: $OUT_DIR"
ls -l "$OUT_DIR/ffmpeg.exe" "$OUT_DIR/ffprobe.exe"
