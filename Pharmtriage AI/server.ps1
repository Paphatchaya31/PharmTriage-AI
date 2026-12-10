param(
    [int]$Port = 8080,
    [switch]$Once
)

$ErrorActionPreference = 'Stop'
$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$WebDir = Join-Path $RootDir 'web'
$SkillDir = Join-Path $RootDir 'SKILL'

$MimeTypes = @{
    '.html' = 'text/html; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.md'   = 'text/markdown; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.ico'  = 'image/x-icon'
}

function Get-SkillPayloadJson {
    if (-not (Test-Path $SkillDir)) {
        throw "SKILL directory not found at $SkillDir"
    }
    $kbPath = Join-Path $SkillDir 'knowledge_base.json'
    $kbRaw = [System.IO.File]::ReadAllText($kbPath, [System.Text.Encoding]::UTF8).Trim()

    $docs = @()
    Get-ChildItem -Path $SkillDir -Filter '*.md' | Sort-Object Name | ForEach-Object {
        $content = [string]([System.IO.File]::ReadAllText($_.FullName, [System.Text.Encoding]::UTF8))
        $docs += [PSCustomObject]@{
            filename = [string]$_.Name
            path     = [string]"SKILL/$($_.Name)"
            content  = $content
        }
    }

    $docsJson = ConvertTo-Json -InputObject @($docs) -Depth 4
    $loadedAt = (Get-Date).ToString('o')
    return "{`"skill_dir`":`"SKILL`",`"loaded_at`":`"$loadedAt`",`"knowledge_base`":$kbRaw,`"markdown_docs`":$docsJson}"
}

function Write-HttpResponse {
    param(
        [System.IO.Stream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$ContentType,
        [byte[]]$BodyBytes
    )
    try {
        $header = "HTTP/1.1 $StatusCode $StatusText`r`n" +
                  "Content-Type: $ContentType`r`n" +
                  "Content-Length: $($BodyBytes.Length)`r`n" +
                  "Cache-Control: no-store`r`n" +
                  "Connection: close`r`n`r`n"
        $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
        $Stream.Write($headerBytes, 0, $headerBytes.Length)
        if ($BodyBytes.Length -gt 0) {
            $Stream.Write($BodyBytes, 0, $BodyBytes.Length)
        }
        $Stream.Flush()
    }
    catch {
        # Client closed connection early; keep server alive
    }
}

$listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
$listener.Start()

Write-Host "==========================================" -ForegroundColor Cyan
Write-Host "  PharmTriage AI Server Running" -ForegroundColor Green
Write-Host "  URL  : http://localhost:$Port/" -ForegroundColor Yellow
Write-Host "  SKILL: $SkillDir" -ForegroundColor Gray
Write-Host "  Press Ctrl+C to stop" -ForegroundColor Gray
Write-Host "==========================================" -ForegroundColor Cyan

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $stream = $client.GetStream()
            $reader = New-Object System.IO.StreamReader($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
            $requestLine = $reader.ReadLine()
            if ([string]::IsNullOrWhiteSpace($requestLine)) {
                $client.Close()
                continue
            }

            # Drain headers
            while ($true) {
                $line = $reader.ReadLine()
                if ($null -eq $line -or $line -eq '') { break }
            }

            $parts = $requestLine.Split(' ')
            $rawUrl = if ($parts.Length -ge 2) { $parts[1] } else { '/' }
            $rawPath = ($rawUrl -split '\?')[0]

            try {
                if ($rawPath -eq '/api/health') {
                    $mdCount = (Get-ChildItem -Path $SkillDir -Filter '*.md' -ErrorAction SilentlyContinue).Count
                    $json = @{
                        status            = 'ok'
                        app               = 'PharmTriage AI'
                        temperature_range = @{ min = 0.1; max = 0.2; default = 0.15 }
                        skill_files_count = $mdCount + 1
                        human_in_the_loop = $true
                    } | ConvertTo-Json -Depth 6
                    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
                    Write-HttpResponse -Stream $stream -StatusCode 200 -StatusText 'OK' -ContentType 'application/json; charset=utf-8' -BodyBytes $bytes
                }
                elseif ($rawPath -eq '/api/skill') {
                    $json = Get-SkillPayloadJson
                    $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
                    Write-HttpResponse -Stream $stream -StatusCode 200 -StatusText 'OK' -ContentType 'application/json; charset=utf-8' -BodyBytes $bytes
                }
                else {
                    $relPath = $rawPath.TrimStart('/')
                    if ([string]::IsNullOrWhiteSpace($relPath)) {
                        $relPath = 'index.html'
                    }
                    $relPath = $relPath -replace '/', '\'
                    $fullPath = [System.IO.Path]::GetFullPath((Join-Path $WebDir $relPath))
                    $webFull = [System.IO.Path]::GetFullPath($WebDir)

                    if (-not $fullPath.StartsWith($webFull, [System.StringComparison]::OrdinalIgnoreCase)) {
                        $bytes = [System.Text.Encoding]::UTF8.GetBytes('Forbidden')
                        Write-HttpResponse -Stream $stream -StatusCode 403 -StatusText 'Forbidden' -ContentType 'text/plain; charset=utf-8' -BodyBytes $bytes
                    }
                    elseif (Test-Path $fullPath -PathType Leaf) {
                        $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
                        $mime = if ($MimeTypes.ContainsKey($ext)) { $MimeTypes[$ext] } else { 'application/octet-stream' }
                        $bytes = [System.IO.File]::ReadAllBytes($fullPath)
                        Write-HttpResponse -Stream $stream -StatusCode 200 -StatusText 'OK' -ContentType $mime -BodyBytes $bytes
                    }
                    else {
                        $bytes = [System.Text.Encoding]::UTF8.GetBytes('Not Found')
                        Write-HttpResponse -Stream $stream -StatusCode 404 -StatusText 'Not Found' -ContentType 'text/plain; charset=utf-8' -BodyBytes $bytes
                    }
                }
            }
            catch {
                $errJson = @{ error = $_.Exception.Message } | ConvertTo-Json
                $bytes = [System.Text.Encoding]::UTF8.GetBytes($errJson)
                Write-HttpResponse -Stream $stream -StatusCode 500 -StatusText 'Internal Server Error' -ContentType 'application/json; charset=utf-8' -BodyBytes $bytes
            }
        }
        catch {
            # Ignore client socket read/disconnect errors so server stays running
        }
        finally {
            $client.Close()
        }

        if ($Once) { break }
    }
}
finally {
    $listener.Stop()
}
