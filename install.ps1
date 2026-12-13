[CmdletBinding()]
param(
    [ValidateSet('install', 'update', 'migrate', 'doctor', 'setup-orca')]
    [string] $Action = 'install',
    [string] $From,
    [string] $Repo,
    [switch] $Live,
    [switch] $Preview
)

$ErrorActionPreference = 'Stop'
$arguments = @((Join-Path $PSScriptRoot 'tools/ioka.mjs'), $Action.ToLowerInvariant())
if ($Live) { $arguments += '--live' }
if ($Preview) { $arguments += '--preview' }
if ($PSBoundParameters.ContainsKey('From')) { $arguments += @('--from', $From) }
if ($PSBoundParameters.ContainsKey('Repo')) { $arguments += @('--repo', $Repo) }
& node @arguments
exit $LASTEXITCODE
