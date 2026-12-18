# Run once in the same Windows account that will perform TL imports.
$ErrorActionPreference = 'Stop'
$target = 'revst-haimurubushi-tl'
if (-not ('RevstTlEnroll' -as [type])) {
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class RevstTlEnroll {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct CREDENTIAL {
    public int Flags; public int Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public int CredentialBlobSize; public IntPtr CredentialBlob; public int Persist;
    public int AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  public static extern bool CredWrite(ref CREDENTIAL credential, int flags);
  [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern bool CredRead(string target, int type, int flags, out IntPtr credential);
  [DllImport("advapi32.dll")]
  static extern void CredFree(IntPtr credential);
  public static string Read(string target) {
    IntPtr p;
    if (!CredRead(target, 1, 0, out p)) {
      int error = Marshal.GetLastWin32Error();
      if (error == 1168) return null;
      throw new System.ComponentModel.Win32Exception(error);
    }
    try {
      var c = (CREDENTIAL)Marshal.PtrToStructure(p, typeof(CREDENTIAL));
      return Marshal.PtrToStringUni(c.CredentialBlob, c.CredentialBlobSize / 2);
    } finally { CredFree(p); }
  }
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
    } finally { Marshal.ZeroFreeCoTaskMemUnicode(c.CredentialBlob); }
  }
}
"@
 }
$mutex = New-Object System.Threading.Mutex($false, 'Local\RevestTlEnroll')
if (-not $mutex.WaitOne(0)) { throw 'Another setup is running' }
$rng = [Security.Cryptography.RandomNumberGenerator]::Create()
$hash = [Security.Cryptography.SHA256]::Create()
$bytes = New-Object byte[] 32
try {
  $value = [RevstTlEnroll]::Read($target)
  $state = 'existing'
  if ($null -eq $value) {
    $rng.GetBytes($bytes)
    $value = 'rsk_' + [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+','-').Replace('/','_')
    [RevstTlEnroll]::Write($target, $value)
    $state = 'created'
  }
  $readBack = [RevstTlEnroll]::Read($target)
  if ($value -cnotmatch '^rsk_[A-Za-z0-9_-]{43}$' -or $readBack -cne $value) {
    throw 'Credential verification failed. Existing value preserved.'
  }
  $digest = $hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($value))
  [pscustomobject]@{ status=$state; sha256=[BitConverter]::ToString($digest).Replace('-','').ToLowerInvariant() } | ConvertTo-Json -Compress
} finally {
  $value = $null
  $readBack = $null
  [Array]::Clear($bytes, 0, $bytes.Length)
  $rng.Dispose()
  $hash.Dispose()
  $mutex.ReleaseMutex()
  $mutex.Dispose()
}
