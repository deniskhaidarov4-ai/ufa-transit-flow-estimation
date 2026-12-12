$out = @()
$roots = @(
    'C:\Program Files\Google\Chrome\Application',
    'C:\Program Files (x86)\Google\Chrome\Application',
    'C:\Program Files\Chromium',
    'C:\Program Files (x86)\Chromium',
    "$env:LOCALAPPDATA\Google\Chrome\Application",
    "$env:LOCALAPPDATA\Chromium"
)
foreach ($root in $roots) {
    if (Test-Path $root) {
        Get-ChildItem -Path $root -Filter 'chrome.exe' -Recurse -ErrorAction SilentlyContinue | Select-Object -First 3 | ForEach-Object {
            $v = $_.DirectoryName
            $exe = Join-Path $v 'chrome.exe'
            if (Test-Path $exe) {
                $out += "VERSION_DIR=$v|EXE=$exe"
            }
        }
    }
}
if ($out.Count -eq 0) {
    $out += 'NONE'
}
$out -join "`n"
