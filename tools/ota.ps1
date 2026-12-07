# =====================================================================
# ota.ps1 — อัปเฟิร์มแวร์ gateway ผ่าน WiFi (E6) แบบกดทีเดียว
# วิธีใช้: แก้ firmware-gateway/include/config.h ตามต้องการ แล้วดับเบิลคลิก tools/ota.cmd
#   - FW_VERSION       เลขเวอร์ชัน (เปลี่ยนเพื่อให้เห็นบนเว็บว่าอัปสำเร็จ)
#   - SIMULATED_NODES  0 = ปกติ, 2 = จำลอง node 101/102 (ทดสอบ scalability)
# สคริปต์: อ่านรหัส OTA จาก secrets.h (ไม่แสดงบนจอ) -> หา IP จาก dashboard -> อัป -> รอจนเว็บเห็นเวอร์ชันใหม่
# =====================================================================
param([string]$Ip)
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$root = Split-Path $PSScriptRoot -Parent
$gw   = Join-Path $root 'firmware-gateway'
$cfg  = Join-Path $gw 'include\config.h'
$sec  = Join-Path $gw 'include\secrets.h'
$pio  = Join-Path $env:USERPROFILE '.platformio\penv\Scripts\pio.exe'
$api  = 'https://smart-sleep-iot.vercel.app/api/data'

function Get-GatewayStatus {
    try { return (Invoke-RestMethod $api -TimeoutSec 15).status[0].status } catch { return $null }
}

# ---- อ่านค่าจาก config.h ----
$config  = [IO.File]::ReadAllText($cfg)
$version = [regex]::Match($config, '#define\s+FW_VERSION\s+"([^"]+)"').Groups[1].Value
$sim     = [int][regex]::Match($config, '#define\s+SIMULATED_NODES\s+(\d+)').Groups[1].Value
Write-Host ""
Write-Host "=== OTA gateway ===" -ForegroundColor Cyan
Write-Host "เวอร์ชันที่จะอัป : $version"
if ($sim -gt 0) { Write-Host "โหมดจำลอง node   : เปิด ($sim ตัว)" -ForegroundColor Yellow }
else            { Write-Host "โหมดจำลอง node   : ปิด" }

# ---- รหัส OTA จาก secrets.h (ไม่พิมพ์ออกจอ) ----
$m = [regex]::Match([IO.File]::ReadAllText($sec), '#define\s+OTA_PASSWORD\s+"([^"]*)"')
if (-not $m.Success) { throw "ไม่เจอ OTA_PASSWORD ใน secrets.h" }
$env:OTA_PASSWORD = $m.Groups[1].Value

# ---- หา IP ของ gateway ----
$before = Get-GatewayStatus
if (-not $Ip -and $before -and $before.ip) { $Ip = $before.ip }
if (-not $Ip) {
    Write-Host "dashboard ไม่ได้บอก IP (gateway อาจเป็นเฟิร์มแวร์เก่าหรือ offline)" -ForegroundColor Yellow
    $Ip = Read-Host "พิมพ์ IP ของ gateway (ดูจากหน้าอุปกรณ์ที่เชื่อมต่อของ hotspot)"
}
if ($before) { Write-Host "ตอนนี้บนบอร์ด   : $($before.fw)  (IP $Ip)" }
Write-Host ""
Write-Host "กำลัง build + อัปโหลด... (ประมาณ 1-2 นาที, พัดลมจะหยุดระหว่างอัป)" -ForegroundColor Cyan

# ---- อัปโหลด ----
# PYTHONUTF8: Windows ภาษาไทยใช้ cp874 ทำให้ PlatformIO พิมพ์แถบความคืบหน้าไม่ได้แล้วค้าง
$env:PYTHONUTF8 = '1'; $env:PYTHONIOENCODING = 'utf-8'
Remove-Item Env:MSYSTEM -ErrorAction SilentlyContinue
$log = Join-Path $env:TEMP 'smartsleep-ota.log'
$ok = $false
for ($try = 1; $try -le 3 -and -not $ok; $try++) {
    if ($try -gt 1) { Write-Host "ลองใหม่ครั้งที่ $try ..." -ForegroundColor Yellow; Start-Sleep -Seconds 10 }
    Remove-Item $log, "$log.err" -ErrorAction SilentlyContinue
    $proc = Start-Process -FilePath $pio -NoNewWindow -PassThru `
            -RedirectStandardOutput $log -RedirectStandardError "$log.err" `
            -ArgumentList @('run', '-d', "`"$gw`"", '-e', 'ota', '-t', 'upload', '--upload-port', $Ip)

    # ตัวอัปมักรอคำตอบจากบอร์ดจนหมดเวลา (บอร์ดรีบูตไปก่อน) จึงตัดสินจากเว็บแทน:
    # เว็บเห็นเวอร์ชันใหม่ + uptime เริ่มนับใหม่ = บอร์ดรันเฟิร์มแวร์ใหม่แล้ว
    $deadline = (Get-Date).AddMinutes(5)
    $exitedAt = $null
    $shown = 0
    $noResponse = $false
    while ((Get-Date) -lt $deadline) {
        Start-Sleep -Seconds 3
        # แสดงความคืบหน้า แต่ซ่อนบรรทัดที่มีรหัส (espota โหมด debug พิมพ์ auth=... ออกมา)
        $lines = @(Get-Content $log, "$log.err" -ErrorAction SilentlyContinue)
        $new = if ($lines.Count -gt $shown) { $lines[$shown..($lines.Count - 1)] } else { @() }
        foreach ($l in $new) {
            if ($l -match 'auth=|Chunk response|^\s*$') { continue }
            if ($l -match 'Uploading:') { continue }
            if ($l -match 'Compiling|Linking|Building|Authenticating|Waiting|Sending|Success|ERROR|Error|SUCCESS|FAILED') { Write-Host "  $l" }
        }
        $shown = $lines.Count
        if ($lines -match 'No response from device') { $noResponse = $true }
        $s = Get-GatewayStatus
        if ($s -and $s.fw -eq $version -and $s.uptime_s -lt 90 -and
            (-not $before -or $s.uptime_s -lt $before.uptime_s)) { $ok = $true; break }
        # ตัวอัปจบไปแล้ว -> ถ้าบอร์ดไม่ตอบ ลองใหม่เลย, ไม่งั้นรอเว็บอีก 60 วิ
        if ($proc.HasExited) {
            if ($noResponse) { break }
            if (-not $exitedAt) { $exitedAt = Get-Date }
            elseif (((Get-Date) - $exitedAt).TotalSeconds -gt 60) { break }
        }
    }
    if (-not $proc.HasExited) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    if (-not $noResponse) { break }   # error แบบอื่น (เช่นรหัสผิด) ลองซ้ำไม่ช่วย
}

Write-Host ""
if ($ok) {
    Write-Host "สำเร็จ: gateway รันเวอร์ชัน $($s.fw) แล้ว (รีบูตมา $($s.uptime_s) วิ)" -ForegroundColor Green
    $ids = @($s.nodes | ForEach-Object { $_.node_id })
    Write-Host "node ที่เห็นตอนนี้: $($ids -join ', ')"
    if ($sim -gt 0) { Write-Host "node จำลองจะขึ้นบนเว็บภายในไม่กี่วินาที (ติดป้าย จำลอง)" -ForegroundColor Yellow }
    if ($sim -gt 0) { Write-Host "อย่าลืม: เดโมเสร็จแก้ SIMULATED_NODES กลับเป็น 0 แล้วรันอีกครั้ง" -ForegroundColor Yellow }
} else {
    Write-Host "ยังไม่เห็นเวอร์ชัน $version บนเว็บ" -ForegroundColor Red
    Write-Host "เช็ค: คอมกับ gateway อยู่ WiFi เดียวกันไหม, IP ถูกไหม ($Ip), gateway online ไหม"
}
