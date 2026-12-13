# @provenance new

# Pinned PowerShell modules for sample verification. They are installed into an
# isolated module path used only by verification (never the user's module path),
# and verify-all sets PSModulePath to that path plus $PSHOME/Modules under -NoProfile.
# Each nupkg was verified against the PowerShell Gallery package hash (SHA-512),
# and its SHA-256 is recorded here.
@{
    Pester = @{
        Version      = '5.9.2'
        Source       = 'https://www.powershellgallery.com/api/v2/package/Pester/5.9.2'
        NupkgSha256  = '98ec757703d92d1a487dbe0f3f76fe3492f2ab3081c095448ea3f93db3dbf1bb'
    }
    PSScriptAnalyzer = @{
        Version      = '1.25.0'
        Source       = 'https://www.powershellgallery.com/api/v2/package/PSScriptAnalyzer/1.25.0'
        NupkgSha256  = '14e634c828eb98efb9f40b2918ba90f139ed5eccdf663a2a747736d996995d60'
    }
}
