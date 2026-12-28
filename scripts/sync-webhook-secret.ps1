<#
.SYNOPSIS
  Deja el secreto del webhook de reportes igual en Vault que en Vercel.

.DESCRIPTION
  El trigger `report-notifier` lee el secreto de Vault en cada disparo (ver la
  migracion 20260826070000). El valor de Vault tiene que ser el mismo que
  SUPABASE_WEBHOOK_SECRET en Vercel.

  Vercel guarda esa variable como sensible: nadie la puede volver a leer, ni desde
  el Dashboard. Si los dos lados se desparejan, se pone un valor nuevo en ambos,
  como dice NOTES.

  El valor se lee como SecureString y se descifra solo el instante necesario para
  mandarlo. No queda en el historial de PSReadLine ni en el scrollback.

.NOTES
  PARA PONER UN VALOR NUEVO. El orden importa, porque entre el paso 2 y el 4 los
  avisos de reporte no llegan; el reporte si se guarda. El ultimo cambio fue el
  2026-11-22.

    1. Genera un valor nuevo. En PowerShell, sin que pase por el historial:
         $b = New-Object byte[] 32
         [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
         [Convert]::ToBase64String($b) | Set-Clipboard
       Queda en el portapapeles y no en pantalla.

    2. Pegalo en Vercel: Settings > Environment Variables >
       SUPABASE_WEBHOOK_SECRET > editar > guardar.

    3. Redespliega. Las variables de entorno NO se aplican al despliegue vivo:
       hasta que no haya un despliegue nuevo, produccion sigue usando el valor
       viejo y este script te dira 401 con el nuevo, correctamente.

    4. Corre este script y pega el mismo valor. Comprueba contra produccion
       antes de tocar Vault, asi que si te saltaste el paso 3 se planta y no
       deja Vault peor de lo que estaba.

  La ventana de los pasos 2 a 4 es inevitable sin soporte para dos secretos a la
  vez.
#>

[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$repoRoot   = Split-Path -Parent $PSScriptRoot
$projectRef = 'oxxdkwywprkfghhbnoto'
$endpoint   = "https://api.supabase.com/v1/projects/$projectRef/database/query"

$tokenLine = Select-String -Path (Join-Path $repoRoot '.env') `
                           -Pattern '^SUPABASE_ACCESS_TOKEN=' -Encoding utf8 |
             Select-Object -First 1
if (-not $tokenLine) { throw "SUPABASE_ACCESS_TOKEN no esta en $repoRoot\.env" }
$token = ($tokenLine.Line -replace '^SUPABASE_ACCESS_TOKEN=', '').Trim().Trim('"').Trim("'")

function Invoke-Sql {
    param([Parameter(Mandatory)][string]$Query)
    $body = @{ query = $Query } | ConvertTo-Json -Compress
    Invoke-RestMethod -Uri $endpoint -Method Post -Body $body `
        -ContentType 'application/json' `
        -Headers @{ Authorization = "Bearer $token" }
}

Write-Host ''
Write-Host 'Sincronizar el secreto del webhook de reportes' -ForegroundColor Cyan
Write-Host '---------------------------------------------'
Write-Host 'El mismo valor que acabas de poner en Vercel, en SUPABASE_WEBHOOK_SECRET.'
Write-Host '(los pasos, en la cabecera de este archivo)' -ForegroundColor DarkGray
Write-Host ''

$secure = Read-Host -Prompt 'Pega el valor' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
    $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
    if ([string]::IsNullOrWhiteSpace($plain)) { throw 'Valor vacio. No se cambio nada.' }

    # Comprobar contra produccion ANTES de escribirlo, para no dejar Vault con un
    # valor que tampoco sirva. Ese fue exactamente el estado que causo el problema.
    Write-Host ''
    Write-Host 'Comprobando contra produccion...' -ForegroundColor DarkGray
    $probe = @{ type = 'UPDATE'; table = 'reports'; schema = 'public'; record = $null; old_record = $null } |
             ConvertTo-Json -Compress
    try {
        Invoke-RestMethod -Uri 'https://vicinomarket.com/api/admin/report-webhook' `
            -Method Post -Body $probe -ContentType 'application/json' `
            -Headers @{ 'x-webhook-secret' = $plain } | Out-Null
        Write-Host '  El secreto es valido: produccion lo acepta.' -ForegroundColor Green
    }
    catch {
        if ($_.Exception.Response.StatusCode.value__ -eq 401) {
            throw 'Produccion responde 401: ese valor NO es el de Vercel. No se cambio nada en Vault.'
        }
        throw
    }

    $escaped = $plain -replace "'", "''"
    $sql = @"
DO `$sync`$
DECLARE v_id uuid;
BEGIN
  SELECT id INTO v_id FROM vault.secrets WHERE name = 'webhook_secret';
  IF v_id IS NULL THEN
    PERFORM vault.create_secret('$escaped', 'webhook_secret',
      'x-webhook-secret de /api/admin/report-webhook. Debe coincidir con SUPABASE_WEBHOOK_SECRET en Vercel.');
  ELSE
    PERFORM vault.update_secret(v_id, '$escaped', 'webhook_secret',
      'x-webhook-secret de /api/admin/report-webhook. Debe coincidir con SUPABASE_WEBHOOK_SECRET en Vercel.');
  END IF;
END `$sync`$;
"@
    Invoke-Sql -Query $sql | Out-Null
}
finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
}

$check = Invoke-Sql -Query @"
SELECT name, length(decrypted_secret)::text AS largo
FROM vault.decrypted_secrets WHERE name = 'webhook_secret'
"@

Write-Host ''
Write-Host "Vault actualizado: $($check.name), $($check.largo) caracteres." -ForegroundColor Green
Write-Host 'Los avisos de reporte ya deberian llegar. Para comprobarlo de punta a punta,'
Write-Host 'crea un reporte de prueba y revisa net._http_response: debe salir 200.'
Write-Host ''
