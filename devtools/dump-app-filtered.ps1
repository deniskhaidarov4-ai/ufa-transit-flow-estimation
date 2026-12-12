$ErrorActionPreference = 'Stop'
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$profile = Join-Path $env:TEMP 'profile-planner-pw2'
Remove-Item -Path $profile -Recurse -Force -ErrorAction SilentlyContinue
$url = 'http://localhost:8352/'
$args = @(
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    "--user-data-dir=$profile",
    '--virtual-time-budget=120000',
    '--dump-dom', $url
)
$proc = Start-Process -FilePath $chrome -ArgumentList $args -PassThru -NoNewWindow
$finished = $proc.WaitForExit(120000)
if (-not $finished) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    Write-Error 'chrome timed out'
    exit 1
}
$out = $proc.StandardOutput.ReadToEnd()
if (-not $out -or $out.Length -eq 0) {
    Write-Error 'no dom output'
    exit 1
}
$dom = [string]$out

function label($name, $needle) {
    $i = $dom.IndexOf($needle, [StringComparison]::Ordinal)
    if ($i -lt 0) {
        return "$name : NOT FOUND"
    }
    $chunk = $dom.Substring($i, [Math]::Min(260, $dom.Length - $i))
    $text = $chunk -replace '<[^>]+>', ' ' -replace '\s+', ' ' -replace '^\s+|\s+$', ''
    return "$name : $text"
}

$result = @()
$result += label 'title' '<title>'
$result += label 'routes-button' 'button[title="Routes"]'
$result += label 'load-file-button' 'button[data-act="load-file"]'
$result += label 'route-list-first' 'li[data-route-key]'

$hasUncaught = $dom.Contains('Uncaught')
$hasError = $dom.Contains('Error')
$result += "console-ok : $($hasUncaught -eq $false -and $hasError -eq $false)"
$result += "uncaught   : $hasUncaught"
$result += "error-text : $hasError"
$result += "dom-length : $($dom.Length)"

$result -join "`n"
