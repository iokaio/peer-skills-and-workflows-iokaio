[CmdletBinding()]
param(
    [ValidateSet('install', 'update', 'migrate', 'doctor', 'setup-orca', 'unlink-hooks')]
    [string] $Action = 'install',
    [string] $From,
    [string] $Repo,
    [ValidateSet('codex','claude','antigravity','copilot')]
    [string] $Engine,
    [ValidateSet('packaged','linked')]
    [string] $Antigravity,
    [string[]] $WorkerProfile,
    [string[]] $Assign,
    [switch] $Live,
    [switch] $CheckHooks,
    [switch] $Preview
)

$ErrorActionPreference = 'Stop'
$arguments = @((Join-Path $PSScriptRoot 'tools/setup.mjs'), $Action.ToLowerInvariant())
if ($Live) { $arguments += '--live' }
if ($CheckHooks) { $arguments += '--check-hooks' }
if ($Preview) { $arguments += '--preview' }
if ($Engine) { $arguments += @('--engine', $Engine.ToLowerInvariant()) }
if ($Antigravity) { $arguments += @('--antigravity', $Antigravity.ToLowerInvariant()) }
foreach ($definition in $WorkerProfile) { $arguments += @('--profile', $definition) }
foreach ($assignment in $Assign) { $arguments += @('--assign', $assignment) }
if ($PSBoundParameters.ContainsKey('From')) { $arguments += @('--from', $From) }
if ($PSBoundParameters.ContainsKey('Repo')) { $arguments += @('--repo', $Repo) }
& node @arguments
exit $LASTEXITCODE
