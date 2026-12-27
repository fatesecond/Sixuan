# A02: Copy exactly the 59 approved seed files into a separate private input package.
param([Parameter(Mandatory=$true)][string]$Source)
$ErrorActionPreference='Stop'
$project=(Resolve-Path -LiteralPath "$PSScriptRoot/..").Path
$base=(Resolve-Path -LiteralPath $Source).Path
if ($base -eq $project -or $project.StartsWith($base+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Seed and target must be separate'}
$spec=Get-Content -LiteralPath "$project/ops/seed-lock.json" -Raw -Encoding utf8 | ConvertFrom-Json
$portable=Test-Path -LiteralPath "$base/app/data/works.json" -PathType Leaf
$layout=if($portable){'app/dist-local'}else{'public'}
$seed=if($portable){'app/data/works.json'}else{'data/works.json'}
$out=Join-Path $project 'releases'
New-Item -Path $out -ItemType Directory -Force | Out-Null
$paths=@(@{src=$seed;dst='data/works.json';hash=$spec.seedSHA256})
foreach($img in $spec.images){
  if ($img.path -notmatch '^/(covers|backdrops)/[\w.-]+\.(jpg|webp|png)$'){throw 'Unexpected media path'}
  $paths+=@{src=$layout+$img.path;dst='public'+$img.path;hash=$img.sha256}
}
if($paths.Count -ne 59){throw 'Unexpected count'}
$archive=Join-Path $out 'Sixuan-Seed54.zip'
$temp=Join-Path $out ('seed-'+[guid]::NewGuid().ToString('N')+'.tmp')
$zip=[IO.Compression.ZipFile]::Open($temp,[IO.Compression.ZipArchiveMode]::Create)
try{
 foreach($route in $paths){
   $file=$base
   foreach($part in ($route.src -split '/')){
    $file=Join-Path $file $part
    if((Get-Item -LiteralPath $file -Force).LinkType){throw 'Linked seed path'}
   }
   $data=[IO.File]::ReadAllBytes($file)
   if([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($data)) -ne $route.hash){throw ('Source differs '+$route.src)}
   $entry=$zip.CreateEntry('Sixuan-Seed54/'+$route.dst,[IO.Compression.CompressionLevel]::Optimal)
   $entry.LastWriteTime=[DateTimeOffset]::new(2026,12,27,0,0,0,[TimeSpan]::Zero)
   $stream=$entry.Open()
   try{$stream.Write($data,0,$data.Length)}finally{$stream.Dispose()}
 }
}finally{$zip.Dispose()}
[IO.File]::Move($temp,$archive,$true)
Get-Item -LiteralPath $archive | Select-Object Name,Length
