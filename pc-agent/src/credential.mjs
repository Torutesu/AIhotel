// @ts-check
// 連携キーの読み出し。本番の PC では Windows の資格情報マネージャー（windows/set-credential.ps1 で登録）に置き、
// 設定ファイル・ログには書かない。試すときだけ環境変数でも渡せる
import { spawnSync } from 'node:child_process'

/**
 * @typedef {{ type: 'windows', target: string } | { type: 'env', name: string }} CredentialSpec
 */

// CredRead を呼んで汎用資格情報のパスワード（= 連携キー）を標準出力に出す。対象名は環境変数で渡す（コマンドに埋め込まない）
const READ_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RevstCred {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  public static extern void CredFree(IntPtr credential);
  public static string Read(string target) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) return null;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      return Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2);
    } finally { CredFree(p); }
  }
}
"@
$value = [RevstCred]::Read($env:REVST_CRED_TARGET)
if ($null -eq $value) { exit 3 }
[Console]::Out.Write($value)
`

/**
 * @param {CredentialSpec} spec
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function readIntegrationKey(spec, env = process.env) {
  if (spec.type === 'env') {
    const value = env[spec.name]
    if (!value) throw new Error(`環境変数 ${spec.name} に連携キーがありません`)
    return value.trim()
  }
  if (process.platform !== 'win32') throw new Error('資格情報マネージャーは Windows でだけ使えます（試すときは credential を env にしてください）')
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', '-'], {
    input: READ_SCRIPT,
    env: { ...env, REVST_CRED_TARGET: spec.target },
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30_000,
  })
  if (result.status === 3) {
    throw new Error(`資格情報マネージャーに「${spec.target}」がありません。windows\\set-credential.ps1 で登録してください`)
  }
  if (result.status !== 0 || !result.stdout) {
    throw new Error(`資格情報マネージャーから連携キーを読めません（${(result.stderr || '').trim().slice(0, 200)}）`)
  }
  return result.stdout.trim()
}
