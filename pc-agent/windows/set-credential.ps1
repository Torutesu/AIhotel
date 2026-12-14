# 連携キーを Windows の資格情報マネージャーに登録する（1回だけ。鍵を作り直したときも）。
# 鍵はレブストの設定タブ「連携キー」で発行した直後に1回だけ表示される rsk_ で始まる文字列。
# メール・チャットに貼らず、この画面に直接入力する。
#   powershell -ExecutionPolicy Bypass -File windows\set-credential.ps1
param([string]$Target = "revst-integration")
$ErrorActionPreference = "Stop"

$secure = Read-Host "連携キー（rsk_...）を入力してください" -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try { $key = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
if (-not $key.StartsWith("rsk_")) { Write-Error "rsk_ で始まる連携キーを入力してください" }

Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RevstCredWrite {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL credential, int flags);
  public static void Write(string target, string secret) {
    CREDENTIAL c = new CREDENTIAL();
    c.Type = 1; // CRED_TYPE_GENERIC
    c.TargetName = target;
    c.UserName = "revst";
    c.Persist = 2; // CRED_PERSIST_LOCAL_MACHINE
    c.CredentialBlobSize = secret.Length * 2;
    c.CredentialBlob = Marshal.StringToCoTaskMemUni(secret);
    try {
      if (!CredWrite(ref c, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeCoTaskMem(c.CredentialBlob); }
  }
}
"@
[RevstCredWrite]::Write($Target, $key)
$key = $null
Write-Host "資格情報マネージャーに「$Target」を登録しました。確認: node revst-agent.mjs status"
