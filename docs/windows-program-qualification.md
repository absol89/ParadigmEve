# Windows approved-folder program qualification

This is an isolated source qualification. It does not enroll a backend in a packaged installation, enable the old shell or terminal, or advertise auto-approval. The first intended operation is an explicit Node script on an offline read-only copy of selected inputs in an approved child folder. It cannot change the original files. The existing folder picker remains authoritative.

Before the Settings switch can be made available:

1. Verify the pinned Microsoft-signed MXC executor against the official 1.3.0 archive, retain the license and SBOM, and make the app own the executor’s install location.
2. Build the Windows handle guard twice from reviewed source using pinned compiler and reference inputs. Require identical pre-signing output. Seal the final artifact in the signed package or trusted manifest and verify the installed digest. Do not copy the development guard binary into a candidate.
3. Verify the pinned signed Node runtime and the native policy on this host. No PATH, uncontained shell, or lower-isolation fallback is allowed.
4. Bind the backend to the same live main-process authority used by Settings and the Core tool. Recheck exact session, approved-folder identity and fresh approval immediately before launch. Keep the approved folder boundary independent of approval.
5. On the packaged candidate, verify a human can enable Run programs, approve once, and run inside an approved child. Check refusal outside the folder, default Deny, revocation during approval and just before launch, unchanged originals, and absence of raw-shell fallback. Keep auto-approval off until it has its own implemented and verified authorization path.
