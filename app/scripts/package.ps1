# Build from the v1.2 project and an existing offline npm cache only.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$project=(Resolve-Path "$PSScriptRoot/..").Path
$out=Join-Path $project 'releases'
$tmp=Join-Path ([IO.Path]::GetTempPath()) ('sixuan-cross-package-'+[guid]::NewGuid().ToString('N'))
$reviewZip=Join-Path $out 'Sixuan-Cross-Review-x64-v1.2.zip'
$sourceZip=Join-Path $out 'Sixuan-Cross-Source-v1.2.zip'
$env:APP_ENV='local'
$env:NPM_CONFIG_OFFLINE='true'
$env:NPM_CONFIG_UPDATE_NOTIFIER='false'
$env:NODE_OPTIONS=''
$env:NODE_PATH=''
$env:SIXUAN_ROOT=''
$env:SIXUAN_PORT=''
$src=Join-Path $tmp 'source/Sixuan'
$app=Join-Path $tmp 'runtime/Sixuan/app'
if (-not (Test-Path -LiteralPath "$project/ops/delta.json" -PathType Leaf)) { throw 'Missing the fixed section 8.1 delta' }
if ($project -match '(?i)[\\/](?:UserData|uploads|\.archive|LocalData|CrossData)(?:[\\/]|$)') { throw 'Build requires a separate source directory' }
New-Item -Path $out,$src,"$app/runtime","$app/licenses" -ItemType Directory -Force|Out-Null
try {
$node=(Get-Command -CommandType Application node.exe | Select-Object -First 1).Source
if ((Get-FileHash -LiteralPath $node).Hash -ne 'B1ACE379282A421FDD144E7B4B6870BEC23DABA268F8919E3405B307D7C5500E'){throw 'Check the license and version for your Windows Node runtime'}
$license=Join-Path $PSScriptRoot 'node-LICENSE.txt'
if((Get-FileHash -LiteralPath $license).Hash -ne '1566D3E45EF9276DDBF693D9EB7E4FA60D25261C13F9FEEBB800158294D88CC8'){throw 'Check license'}
Copy-Item -LiteralPath $node -Destination "$app/runtime/node.exe"
Copy-Item -LiteralPath $license -Destination "$app/runtime/LICENSE.txt"
function Copy-ReleaseSource([string]$entry) {
  $path=Join-Path $project $entry
  $item=Get-Item -LiteralPath $path -Force
  if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing a linked source: $entry" }
  if ($entry -match '(?i)(^|/)(UserData|LocalData|CrossData|private-media|uploads|outbox|node_modules|data|covers|backdrops|Sixuan-Seed54|\.archive|\.local)(?:/|$)') {
    throw "Refusing private data or seeds in the release: $entry"
  }
  $target=Join-Path $src $entry
  if ($item.PSIsContainer) {
    New-Item -Path $target -ItemType Directory -Force | Out-Null
    foreach ($child in (Get-ChildItem -LiteralPath $path -Force)) {
      Copy-ReleaseSource "$entry/$($child.Name)"
    }
    return
  }
  if ($entry -notmatch '^(?:ui|server|ops|tests|scripts|docs)/.+\.(?:ts|tsx|mjs|js|css|md|cmd|ps1|txt)$' -and
      $entry -notmatch '^(?:ops/(?:delta|seed-lock)\.json|public/favicon\.svg|public/fonts/[\w.-]+\.(?:txt|woff2)|main\.tsx|index\.html|package(?:-lock)?\.json|tsconfig\.json|vite\.config\.ts|\.gitignore|README\.md|CHANGELOG\.md)$') {
    throw "Unapproved release input: $entry"
  }
  if ($item.Name -match '^(?:admin-password|local-secret|\.env)') { throw 'Refusing private credentials' }
  Copy-Item -LiteralPath $path -Destination $target
}
foreach ($entry in @('ui','server','main.tsx','index.html','ops','public','package-lock.json','package.json','tests','tsconfig.json','vite.config.ts','scripts','docs','.gitignore','README.md','CHANGELOG.md')){
 if(Test-Path -LiteralPath (Join-Path $project $entry)){Copy-ReleaseSource $entry}
}
function Pack-LocalEdition([string]$path,[string]$zip){
  [IO.Compression.ZipFile]::CreateFromDirectory($path,$zip,[IO.Compression.CompressionLevel]::Optimal,$true,[Text.Encoding]::UTF8)
}
Pack-LocalEdition $src "$tmp/source.zip"
Push-Location $src
try{
 npm ci --offline --ignore-scripts --no-audit --no-fund --include=dev --include=optional
 if($LASTEXITCODE){throw 'clean installation failed'}
 npm run typecheck
 if($LASTEXITCODE){throw 'types failed'}
 npm run build
 if($LASTEXITCODE){throw 'build failed'}
 npm test
 if($LASTEXITCODE){throw 'tests failed'}
 foreach($entry in @('server','ops','dist','package.json','package-lock.json')){Copy-Item -LiteralPath "$src/$entry" -Destination "$app/$entry" -Recurse}
 foreach ($package in @('react','react-dom','scheduler','lucide-react')){
   $file=Get-ChildItem -LiteralPath "$src/node_modules/$package" -Filter 'LICENSE*' -File|Select-Object -First 1
   Copy-Item -LiteralPath $file.FullName -Destination "$app/licenses/$package.txt"
 }
}finally{Pop-Location}
Push-Location $app
try{
 npm ci --offline --ignore-scripts --no-audit --no-fund --omit=dev --include=optional
 if($LASTEXITCODE){throw 'runtime install failed'}
}finally{Pop-Location}
$bundle=Split-Path -Parent $app
function Save-WindowsText([string]$source,[string]$dest,[bool]$bom){
 $s=(Get-Content -LiteralPath "$PSScriptRoot/$source" -Raw -Encoding utf8) -replace '\r?\n',"`r`n"
 [IO.File]::WriteAllText("$bundle/$dest",$s,[Text.UTF8Encoding]::new($bom))
}
Save-WindowsText 'start.cmd' '启动本地评审.cmd' $false
Save-WindowsText 'import.cmd' '导入跨电脑草稿.cmd' $false
Save-WindowsText 'usage.txt' '使用说明.txt' $true
Pack-LocalEdition $bundle "$tmp/runtime.zip"
$test=Join-Path $tmp '新目录 解压核对'
[IO.Compression.ZipFile]::ExtractToDirectory("$tmp/runtime.zip",$test)
& $node "$PSScriptRoot/check-package.mjs" "$test/Sixuan"
if($LASTEXITCODE){throw 'Portable runtime check failed'}
$inputs=Join-Path $out 'Sixuan-Seed54.zip'
if(Test-Path -LiteralPath $inputs){
  $pair=Join-Path $tmp '跨电脑 双包验证'
  [IO.Compression.ZipFile]::ExtractToDirectory("$tmp/runtime.zip",$pair)
  [IO.Compression.ZipFile]::ExtractToDirectory($inputs,$pair)
  & $node "$PSScriptRoot/check-pair.mjs" $pair
  if($LASTEXITCODE){throw 'Paired archive verification failed'}
}
Copy-Item -LiteralPath "$tmp/runtime.zip" -Destination $reviewZip -Force
Copy-Item -LiteralPath "$tmp/source.zip" -Destination $sourceZip -Force
$deliverables=@($reviewZip,$sourceZip)
if(Test-Path -LiteralPath $inputs){ $deliverables+=$inputs }
Get-FileHash -LiteralPath $deliverables | ForEach-Object {"$($_.Hash)  $([IO.Path]::GetFileName($_.Path))"} | Set-Content -LiteralPath "$out/SHA256SUMS.txt" -Encoding ascii
Get-Item -LiteralPath $reviewZip,$sourceZip | Format-Table Name,Length
} finally {
# Only the disposable directory above, after resolving its actual location.
$parent=(Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path.TrimEnd('\')
$actual=(Resolve-Path -LiteralPath $tmp).Path
if((Split-Path -Parent $actual) -eq $parent -and (Split-Path -Leaf $actual) -match '^sixuan-cross-package-[a-f0-9]{32}$'){
 Remove-Item -LiteralPath $actual -Recurse -Force
}
}
