# Windows 代码签名

## 现状（2026-12-06）

- **GitHub Release v0.3.1 的 `Duplex-Setup-0.3.1.exe` 仍是未签名版本。** 公开分发不应使用自签名证书。
- 本机另有一份**自签名**构建用于验证签名链路：
  - 证书：`CN=Duplex Local Signing, O=Duplex`，Thumbprint `500E6B84EAE090F5574B4879193D404D4701C284`
  - PFX：`%USERPROFILE%\.duplex-signing\duplex-selfsigned.pfx`（密码在同目录 `password.txt`，**不要提交/外传**）
  - 已加入 **当前用户** 的根证书区，因此本机 `Get-AuthenticodeSignature` 为 `Valid`
  - 安装包 SHA256：`1566142F906F57B51C30975780E14D58A26E884524DB11737BD4E93855746AFE`（112.08 MB）
  - 该自签名包**没有上传**到 GitHub，也不应该上传

自签名只能证明"文件未被改动 + 签名流程可用"，**不能让其他机器的 SmartScreen 放行**。

## 正式签名需要什么

受信任的 Authenticode 签名必须来自受信任 CA，需要你的主体身份验证。三种可行路线：

### 1) OV 代码签名证书（推荐起步）

- 从 DigiCert / Sectigo / SSL.com 等购买 OV Code Signing 证书
- 导出 `.pfx`，构建时设置：

```powershell
$env:CSC_LINK = 'C:\path\to\duplex-ov.pfx'
$env:CSC_KEY_PASSWORD = '<password>'
npm run dist
```

electron-builder 会自动签名 `Duplex.exe`、卸载器和 NSIS 安装包，并使用 `package.json` 里的 SHA-256 + RFC3161 时间戳配置。

### 2) EV 代码签名证书

- EV 通常使用硬件令牌/云 HSM，不能直接导出 PFX
- 用厂商工具（或 `signtool` + 证书主题）签名，或改用云签名服务
- EV 对 SmartScreen 信誉建立更快，但仍不是"立即无警告"

### 3) Azure Trusted Signing（云签名）

- 需要 Azure 订阅 + 身份验证（组织/个人）
- 用 `signtool` 的 Trusted Signing 插件或 electron-builder 的 Azure 配置
- 适合 CI，不需要把 PFX 放在构建机上

## 验证

```powershell
Get-AuthenticodeSignature .\release\'Duplex Setup 0.3.1.exe' | Format-List Status, SignerCertificate
& 'C:\Program Files (x86)\Windows Kits\10\bin\10.0.26100.0\x64\signtool.exe' verify /pa /v .\release\'Duplex Setup 0.3.1.exe'
```

预期：`Status: Valid`、`Number of files successfully Verified: 1`。

## 自签名的创建与清理（本机）

```powershell
# 创建（已执行过，重新执行会复用同名证书）
$cert = New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Duplex Local Signing, O=Duplex' `
  -KeyUsage DigitalSignature -KeyAlgorithm RSA -KeyLength 3072 -HashAlgorithm SHA256 `
  -CertStoreLocation Cert:\CurrentUser\My -NotAfter (Get-Date).AddYears(2)

# 信任（仅当前用户；会弹一次确认时用 certutil 非交互方式）
Export-Certificate -Cert $cert -FilePath "$env:TEMP\duplex-local.cer"
certutil -user -addstore -f Root "$env:TEMP\duplex-local.cer"

# 取消信任
certutil -user -delstore Root 500E6B84EAE090F5574B4879193D404D4701C284
Remove-Item Cert:\CurrentUser\My\500E6B84EAE090F5574B4879193D404D4701C284
```

## CI 建议

- 把 PFX 以 base64 存进 `CSC_LINK` secret，密码存 `CSC_KEY_PASSWORD`
- 或使用 Azure Trusted Signing + OIDC，避免长期私钥
- 构建后跑 `signtool verify /pa`，失败则阻止发布
- 发布前确认 `Get-AuthenticodeSignature` 为 `Valid`，再把安装包上传到 Release

## 注意

- 不要把 `.pfx` / `.p12` / 密码提交到仓库（`.gitignore` 已忽略，但别依赖它）
- 自签名包不要作为正式版资产；当前 Release 保持未签名是诚实的
- SmartScreen 还受下载量/信誉影响，新证书也可能先警告一段时间
