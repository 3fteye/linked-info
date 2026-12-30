# Cargo can place a test harness in deps or in a package-specific build directory.
# Both the manifest runner and the loader diagnostics must bind to that exact file.
function Resolve-WindowsTestBinary {
    param([string]$BinaryPath, [string]$InvalidCode)

    if ([string]::IsNullOrWhiteSpace($BinaryPath)) { throw $InvalidCode }
    $binary = Get-Item -LiteralPath $BinaryPath -ErrorAction Stop
    if ($binary.PSIsContainer -or ($binary.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
        throw $InvalidCode
    }
    if ($binary.Name -notmatch '^linked_info_(desktop|capture)_lib-([0-9a-f]+)\.exe$') {
        throw $InvalidCode
    }
    $repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    $debug = Join-Path $repoRoot 'target/debug'
    $deps = Join-Path $debug 'deps'
    $out = Join-Path $debug "build/linked-info-$($Matches[1])/$($Matches[2])/out"
    if ($binary.DirectoryName -ne $deps -and $binary.DirectoryName -ne $out) {
        throw $InvalidCode
    }

    # A junction can redirect an otherwise valid path outside the checkout.
    $directory = $binary.DirectoryName
    while ($directory -ne $repoRoot) {
        $parent = Get-Item -LiteralPath $directory -ErrorAction Stop
        if (-not $parent.PSIsContainer -or ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) {
            throw $InvalidCode
        }
        $directory = [IO.Path]::GetDirectoryName($directory)
    }
    return $binary
}
