# Run as the account that owns the project. No changes to the application data.
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
$folder = $project
foreach ($part in @('node_modules', 'electron', 'dist')) {
    $folder = Join-Path $folder $part
    $item = Get-Item -LiteralPath $folder
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Caminho inesperado. Nenhuma permissao alterada.'
    }
}
if (!(Test-Path -LiteralPath (Join-Path $folder 'electron.exe') -PathType Leaf)) {
    throw 'Electron nao encontrado.'
}
$links = Get-ChildItem -LiteralPath $folder -Force -Recurse -Attributes ReparsePoint
if ($links) { throw 'Links encontrados. Operacao cancelada.' }
& "$env:SystemRoot\System32\icacls.exe" $folder /grant '*S-1-15-2-1:(OI)(CI)(RX)'
if ($LASTEXITCODE -ne 0) { throw 'Sem permissao. Execute como proprietario do projeto.' }
foreach ($path in @($folder,(Join-Path $folder 'electron.exe'))) {
    $allowed = (Get-Acl -LiteralPath $path).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) |
        Where-Object { $_.IdentityReference.Value -eq 'S-1-15-2-1' -and $_.AccessControlType -eq 'Allow' -and
            ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadAndExecute) -eq [Security.AccessControl.FileSystemRights]::ReadAndExecute }
    if (!$allowed) { throw "Falha ao verificar a permissao em $path" }
}
Write-Output "Permissao de leitura e execucao verificada em $folder."
