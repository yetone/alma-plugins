$ErrorActionPreference='Stop'
$framework=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$bun=Get-Command bun.exe -ErrorAction SilentlyContinue
if($bun){$tool=$bun.Source}else{$tool=Join-Path $env:LOCALAPPDATA 'Programs\Alma\alma-server\resources\bun\bun.exe'}
Push-Location $PSScriptRoot
try {
 & $tool build main.ts --target node --format esm --external electron --external zod --outfile main.js
 if($LASTEXITCODE){throw 'Bun build failed'}
 & "$framework\csc.exe" /nologo /target:exe /optimize+ /platform:x64 /out:PrismLayer.exe "/lib:$framework\WPF" /reference:WindowsBase.dll,PresentationCore.dll,PresentationFramework.dll,System.Xaml.dll PrismLayer.cs
 if($LASTEXITCODE){throw 'WPF build failed'}
 node --check main.js
 if($LASTEXITCODE){throw 'Syntax check failed'}
} finally {Pop-Location}
