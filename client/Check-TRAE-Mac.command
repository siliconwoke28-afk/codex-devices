#!/bin/bash
# Standalone repair for Codex Devices 1.2. No server credentials or model requests.
set -eu
umask 077
cd "$HOME"
case "$HOME" in /*) ;; *) exit 1 ;; esac
export PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH"
fail(){ printf '\n%s\n' "$1" >&2; exit 1; }
agree(){
  local answer
  printf '%s [y/N] ' "$1"
  IFS= read -r answer || return 1
  [[ "$answer" == y || "$answer" == Y ]]
}
find_cli(){
  local dir exe
  for dir in "$HOME/.local/bin" "$HOME/.trae/bin" "$HOME/.traecli/bin" /usr/local/bin /opt/homebrew/bin "$HOME/.npm-global/bin" \
    "${TRAECLI_INSTALL_DIR:-}" "${XDG_BIN_HOME:-}" "${TRAEX_INSTALL_DIR:-}" "$HOME/bin"; do
    [[ "$dir" == /* ]] || continue
    for exe in traecli trae-cli traex; do
      if [[ -f "$dir/$exe" && -x "$dir/$exe" ]]; then
        cli="$dir/$exe"
        return 0
      fi
    done
  done
  for exe in traecli trae-cli traex; do
    cli=$(type -P "$exe" || true)
    if [[ "$cli" == /* && -f "$cli" && -x "$cli" ]]; then return 0; fi
  done
  return 1
}
printf '%s\n' 'Codex Devices · TRAE CLI 检查' '已有 TraeWork 聊天可直接使用「桌面对话 · MCP 收件箱」，无需安装 CLI。'
if ! find_cli; then
  printf '%s\n' '未找到可执行的 TRAE CLI。独立接单需要另外安装并登录。' '将使用 TRAE 中国官网安装程序，安装到 ~/.local/bin。'
  agree '下载并运行 https://trae.cn/trae-cli/install.sh ？' || { echo '已取消，未安装。'; exit 0; }
  tmp=$(mktemp -d "${TMPDIR:-/tmp}/devices-trae.XXXXXXXX")
  trap 'rm -f "$tmp/install.sh"; rmdir "$tmp"' EXIT
  /usr/bin/curl -q -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 15 --max-time 90 \
    https://trae.cn/trae-cli/install.sh -o "$tmp/install.sh" || fail '下载失败。请检查网络后重试。'
  /bin/sh -n "$tmp/install.sh" || fail '下载内容异常，未执行。'
  TRAECLI_INSTALL_DIR="$HOME/.local/bin" TRAECLI_INSTALL_MIGRATE_BREW=0 TRAECLI_INSTALL_REMOVE_BREW=0 \
    /bin/sh "$tmp/install.sh" --keep-existing-commands || fail '安装未完成，请检查上面的官方安装提示。'
  find_cli || fail '安装后仍未找到命令。请核对 ~/.local/bin/traecli 的执行权限。'
fi
printf '已找到 %s\n' "$cli"
export PATH="$(dirname "$cli"):$PATH"
"$cli" --version || fail '命令无法运行，请检查版本与执行权限。'
"$cli" --permission-mode default acp serve --help >/dev/null || fail '此命令不支持 ACP。请更新 TRAE CLI。'
echo '命令支持 ACP。请在 Devices → TRAE → 检测命令并选项目。'
printf '如检测不到，点「手动选择命令」，按 ⌘⇧G，粘贴以下完整路径并回车。\n%s\n' "$cli"
echo '首次使用请在 TRAE CLI 中完成登录。登录后按 Ctrl+C 退出，回到 Devices 开启接单。'
if agree '现在启动 TRAE CLI 登录或检查账号？'; then
  "$cli"
fi
