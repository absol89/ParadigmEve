# Windows approved-folder programs

This candidate runs an explicitly named Node script offline on read-only copies of explicitly named files in a child of a folder chosen through Eve’s existing folder picker. It cannot change the originals. PowerShell, CMD, interactive terminals, package installation, network access and unrelated provider workers are not admitted by this route.

Both Settings switches default off. Run programs enables the route after the installed Windows sandbox proves that it can run the packaged check. Auto-approve in approved folders is a separate opt-in for this same offline snapshot route. Otherwise the desktop shows an exact one-time approval. Turning either switch off, removing the grant or changing the owning session cancels pending execution. Turning Run programs off clears the second switch.

## Private Windows x64 candidate

Run scripts/stage-contained-programs.ps1 with the verified Microsoft MXC SDK 1.3.0 archive. It requires the pinned compiler and Windows reference assemblies; it compiles the first-party handle guard twice from tracked source and checks both digests. The signed Microsoft executor, MIT notice and SPDX manifests are staged alongside the guard. Use the existing signed Node 24.22.1 prerequisite; there is no PATH fallback.

Before installation, run the focused integration tests using the exact candidate resources, then verify the clean build and the packaged resources. On the installed candidate, confirm the normal switch, approved child execution, denial, revocation and unchanged original files. The first release is scoped to the exactly proven Prime ChatGPT session. It is not a mobile approval bridge, a full unconfined shell or a guarantee about independently running provider tools.
