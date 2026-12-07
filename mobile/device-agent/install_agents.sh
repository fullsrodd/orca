#!/data/data/com.termux/files/usr/bin/bash
# Installs the official Claude Code (linux-arm64, glibc via glibc-runner) and Codex (static musl)
# binaries into ~/.local/share/orchimera and wraps them with the Android DNS/TLS environment.
set -euo pipefail
S="$HOME/.local/share/orchimera"
BIN="$HOME/.local/bin"
mkdir -p "$S/bin" "$BIN" "$HOME/orchimera-workspace" "$PREFIX/tmp"
chmod 700 "$S"

echo '== Termuxのパッケージを入れています'
pkg update -y
pkg install -y python curl tar ripgrep git glibc-repo
pkg install -y glibc-runner

if [ ! -s "$PREFIX/glibc/etc/resolv.conf" ]; then
  mkdir -p "$PREFIX/glibc/etc"
  printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' > "$PREFIX/glibc/etc/resolv.conf"
fi

cat > "$S/agent-env.sh" <<'ENV'
S="$HOME/.local/share/orchimera"
if ! (exec 3<>/dev/tcp/127.0.0.1/18765) 2>/dev/null; then
  nohup python "$S/net_proxy.py" >/dev/null 2>&1 &
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    (exec 3<>/dev/tcp/127.0.0.1/18765) 2>/dev/null && break
    sleep 0.2
  done
fi
export HTTPS_PROXY=http://127.0.0.1:18765 https_proxy=http://127.0.0.1:18765
export NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost
export SSL_CERT_FILE="$PREFIX/etc/tls/cert.pem"
export TMPDIR="$PREFIX/tmp" CLAUDE_CODE_TMPDIR="$PREFIX/tmp"
export USE_BUILTIN_RIPGREP=0 DISABLE_AUTOUPDATER=1
export SHELL="$PREFIX/bin/bash"
ENV

echo '== Claude Code（公式 linux-arm64）を取得しています'
meta="$(curl -fsSL https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64/latest)"
url="$(printf '%s' "$meta" | python -c 'import json,sys;print(json.load(sys.stdin)["dist"]["tarball"])')"
sum="$(printf '%s' "$meta" | python -c 'import json,sys;print(json.load(sys.stdin)["dist"]["shasum"])')"
work="$(mktemp -d "$PREFIX/tmp/orchimera-claude.XXXXXX")"
curl -fL --progress-bar "$url" -o "$work/claude.tgz"
echo "$sum  $work/claude.tgz" | sha1sum -c - >/dev/null
tar xzf "$work/claude.tgz" -C "$work"
install -m 755 "$work/package/claude" "$S/bin/claude"
rm -rf "$work"

echo '== Codex（公式 aarch64 musl）を取得しています'
work="$(mktemp -d "$PREFIX/tmp/orchimera-codex.XXXXXX")"
curl -fL --progress-bar \
  https://github.com/openai/codex/releases/latest/download/codex-aarch64-unknown-linux-musl.tar.gz \
  -o "$work/codex.tgz"
tar xzf "$work/codex.tgz" -C "$work"
codex_bin="$(find "$work" -type f -name 'codex*' ! -name '*.tgz' | head -n 1)"
install -m 755 "$codex_bin" "$S/bin/codex"
rm -rf "$work"

cat > "$BIN/claude" <<'WRAP'
#!/data/data/com.termux/files/usr/bin/bash
. "$HOME/.local/share/orchimera/agent-env.sh"
exec grun "$HOME/.local/share/orchimera/bin/claude" "$@"
WRAP
cat > "$BIN/codex" <<'WRAP'
#!/data/data/com.termux/files/usr/bin/bash
. "$HOME/.local/share/orchimera/agent-env.sh"
exec "$HOME/.local/share/orchimera/bin/codex" "$@"
WRAP
# Codex's Linux sandbox (bubblewrap/landlock) is unavailable on Android; the Termux app sandbox is the boundary.
mkdir -p "$HOME/.codex"
grep -q '^sandbox_mode' "$HOME/.codex/config.toml" 2>/dev/null ||
  { printf 'sandbox_mode = "danger-full-access"\napproval_policy = "on-request"\n'; cat "$HOME/.codex/config.toml" 2>/dev/null || true; } > "$HOME/.codex/config.toml.new"
[ -f "$HOME/.codex/config.toml.new" ] && mv "$HOME/.codex/config.toml.new" "$HOME/.codex/config.toml"
chmod 755 "$BIN/claude" "$BIN/codex"
grep -q 'orchimera: local bin' "$HOME/.bashrc" 2>/dev/null ||
  printf '\nexport PATH="$HOME/.local/bin:$PATH" # orchimera: local bin\n' >> "$HOME/.bashrc"

echo
"$BIN/claude" --version || echo 'Claude Code の起動確認に失敗しました'
"$S/bin/codex" --version || echo 'Codex の起動確認に失敗しました'
echo
echo '完了しました。Orchimeraアプリに戻り、「Claude Codeを起動」か「Codexを起動」を押してください。'
echo '初回はログイン画面が出ます。表示されたURLを開いてログインしてください。'
