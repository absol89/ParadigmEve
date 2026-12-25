import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-ignore js-yaml is a transitive electron-builder dependency; tests only need its runtime parser.
import { load as loadYaml } from 'js-yaml';
// @ts-ignore Build scripts are intentionally plain ESM JavaScript.
import * as packagingVersions from '../scripts/packaging-versions.mjs';
// @ts-ignore Build scripts are intentionally plain ESM JavaScript.
import * as packagingTargets from '../scripts/packaging-targets.mjs';
// @ts-ignore Build scripts are intentionally plain ESM JavaScript.
import { assertReleaseAbsent } from '../scripts/check-release-absent.mjs';
import { type ReleasePlatform, PLATFORMS, assertCanAdd, assertCandidateRun, candidateFiles, packageAssets, packageMatrix, publicChecksums, releaseNotes, selectedPlatforms } from '../scripts/release-platforms.mjs';
// @ts-ignore Build scripts are intentionally plain ESM JavaScript.
import { assertCurrentTunnelRelease } from '../scripts/verify-current-tunnel.mjs';
// @ts-ignore Build scripts are intentionally plain ESM JavaScript.
import * as macOSAuditUtils from '../scripts/macos-audit-utils.mjs';
const { RIPGREP, TUNNEL_CLIENT } = packagingVersions;
const {
  assertCompatibleMacOSDeploymentTargets,
  assertNoTrustBearingMacCodeSignature,
  macOSDeploymentTargetsFromOtool,
  withOtoolSafePath
} = macOSAuditUtils;
const {
  normalizeArch,
  normalizePlatform,
  PLATFORM_INFO,
  sharpPackagesFor,
  SUPPORTED_ARCHES,
  SUPPORTED_PLATFORMS,
  tarExecutableForPlatform,
  unpackedDirectoryPattern
} = packagingTargets;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** The notes that ship with this tree's version, so the checks below read what the release will say. */
const currentReleaseNotes = () => {
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
  return readFileSync(path.join(root, 'docs', 'release-notes', `v${version}.md`), 'utf8');
};

function yamlFile(relative: string): any {
  return loadYaml(readFileSync(path.join(root, ...relative.split('/')), 'utf8'));
}

function bitmapInfo(relative: string) {
  const data = readFileSync(path.join(root, ...relative.split('/')));
  return {
    signature: data.toString('ascii', 0, 2),
    fileSize: data.readUInt32LE(2),
    dataOffset: data.readUInt32LE(10),
    dibSize: data.readUInt32LE(14),
    width: data.readInt32LE(18),
    height: data.readInt32LE(22),
    planes: data.readUInt16LE(26),
    bitsPerPixel: data.readUInt16LE(28),
    compression: data.readUInt32LE(30),
    actualSize: data.length
  };
}

describe('cross-platform packaging targets', () => {
  it('normalizes supported OS spellings and rejects unsupported targets', () => {
    expect(normalizePlatform('windows')).toBe('win32');
    expect(normalizePlatform('macos')).toBe('darwin');
    expect(normalizePlatform('linux')).toBe('linux');
    expect(normalizeArch('x64')).toBe('x64');
    expect(normalizeArch('arm64')).toBe('arm64');
    expect(() => normalizePlatform('freebsd')).toThrow(/Unsupported packaging platform/);
    expect(() => normalizeArch('ia32')).toThrow(/Unsupported packaging architecture/);
  });

  it('pins tunnel-client and ripgrep for every release OS/CPU pair', () => {
    for (const platform of SUPPORTED_PLATFORMS) {
      for (const arch of SUPPORTED_ARCHES) {
        expect(TUNNEL_CLIENT.targets[platform][arch].sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(RIPGREP.targets[platform][arch].sha256).toMatch(/^[0-9a-f]{64}$/);
        expect(PLATFORM_INFO[platform].builderFlag).toMatch(/^--(?:win|mac|linux)$/);
      }
    }
    expect(RIPGREP.targets.linux.x64.triple).toBe('unknown-linux-musl');
    expect(RIPGREP.targets.linux.arm64.triple).toBe('unknown-linux-musl');
  });

  it('fails closed unless the pinned tunnel-client is OpenAI\'s current stable release', async () => {
    const response = (body: Record<string, unknown>, status = 200) => async () =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' }
      });

    await expect(assertCurrentTunnelRelease({
      pinnedVersion: 'v0.0.14',
      fetchImpl: response({ tag_name: 'v0.0.14', draft: false, prerelease: false })
    })).resolves.toMatchObject({ tag_name: 'v0.0.14' });
    await expect(assertCurrentTunnelRelease({
      pinnedVersion: 'v0.0.13',
      fetchImpl: response({ tag_name: 'v0.0.14', draft: false, prerelease: false })
    })).rejects.toThrow(/v0\.0\.13 is stale.*v0\.0\.14/);
    await expect(assertCurrentTunnelRelease({
      pinnedVersion: 'v0.0.14',
      fetchImpl: response({ message: 'rate limited' }, 403)
    })).rejects.toThrow(/refusing to publish without proving the pin is current/);
  });

  it('selects only target Sharp packages and unpacked directory families', () => {
    expect(sharpPackagesFor('win32', 'x64')).toEqual(['@img/sharp-win32-x64']);
    expect(sharpPackagesFor('darwin', 'arm64')).toEqual([
      '@img/sharp-darwin-arm64',
      '@img/sharp-libvips-darwin-arm64'
    ]);
    expect(sharpPackagesFor('linux', 'x64')).toEqual([
      '@img/sharp-linux-x64',
      '@img/sharp-libvips-linux-x64'
    ]);
    expect(unpackedDirectoryPattern('win32').test('win-arm64-unpacked')).toBe(true);
    expect(unpackedDirectoryPattern('darwin').test('mac-arm64')).toBe(true);
    expect(unpackedDirectoryPattern('linux').test('linux-unpacked')).toBe(true);
    expect(unpackedDirectoryPattern('linux').test('mac-arm64')).toBe(false);
  });

  it('uses the host archive command spelling on every CI operating system', () => {
    expect(tarExecutableForPlatform('win32')).toBe('tar.exe');
    expect(tarExecutableForPlatform('darwin')).toBe('tar');
    expect(tarExecutableForPlatform('linux')).toBe('tar');
  });

  it('keeps scripts for all six release targets and legacy Windows aliases', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    for (const script of [
      'dist', 'dist:x64', 'dist:arm64',
      'dist:mac:x64', 'dist:mac:arm64',
      'dist:linux:x64', 'dist:linux:arm64'
    ]) expect(pkg.scripts[script]).toBeTypeOf('string');
  });

  it('defaults local entrypoints to debug and release packaging selects debug explicitly', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const vite = readFileSync(path.join(root, 'electron.vite.config.ts'), 'utf8');
    const packageScript = readFileSync(path.join(root, 'scripts', 'package.mjs'), 'utf8');
    const buildScript = readFileSync(path.join(root, 'scripts', 'build.mjs'), 'utf8');
    const release = yamlFile('.github/workflows/release.yml');
    const builder = yamlFile('electron-builder.yml');

    expect(pkg.scripts.dev).toBe('node scripts/build.mjs --command dev');
    expect(pkg.scripts.build).toBe('node scripts/build.mjs');
    expect(pkg.scripts.dist).toContain('node scripts/package.mjs');
    expect(buildScript).toContain("normalizeBuildFlavor(value('flavor') ?? process.env[BUILD_FLAVOR_ENV])");
    expect(packageScript).toContain("normalizeBuildFlavor(value('flavor', process.env[BUILD_FLAVOR_ENV]))");
    expect(vite).toContain('__PARADIGMEVE_BUILD_FLAVOR__');
    expect(vite.match(/define: compileTimeFlavor\b/g)).toHaveLength(2);
    expect(vite).toMatch(/main:\s*{[\s\S]*?define:\s*{\s*\.\.\.compileTimeFlavor,\s*__EVE_WINDOWS_HOST_GUARD_SHA256__/);
    expect(packageScript).toContain("'--host-guard-sha256', packedHostGuardSha");
    expect(release.jobs.package.env.PARADIGMEVE_BUILD_FLAVOR).toBe('debug');
    expect(builder.nsis.artifactName).toBe('ParadigmEve-Windows-${arch}${env.PARADIGMEVE_ARTIFACT_FLAVOR_SUFFIX}.${ext}');
    expect(builder.mac.artifactName).toBe('ParadigmEve-macOS-${arch}${env.PARADIGMEVE_ARTIFACT_FLAVOR_SUFFIX}.${ext}');
    expect(builder.linux.artifactName).toBe('ParadigmEve-Linux-${env.COS_PACKAGE_ARCH}${env.PARADIGMEVE_ARTIFACT_FLAVOR_SUFFIX}.${ext}');
  });

  it('keeps the local-network lab out of static non-debug-visible markup and gates its renderer and IPC entrypoints on debug', () => {
    const html = readFileSync(path.join(root, 'src', 'renderer', 'index.html'), 'utf8');
    const renderer = readFileSync(path.join(root, 'src', 'renderer', 'main.ts'), 'utf8');
    const ipc = readFileSync(path.join(root, 'src', 'main', 'ipc.ts'), 'utf8');

    expect(html).not.toContain('Local network lab');
    expect(html).not.toContain('Create group');
    expect(html).not.toContain('Join group');
    expect(renderer).toContain("if (BUILD_FLAVOR !== 'debug') return;");
    expect(ipc).toContain('if (lanPeerRuntimeAvailable(BUILD_FLAVOR))');
  });

  it('pins Electron 43.8.6 exactly and proves packaged runners use those runtime bytes', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    const smoke = readFileSync(path.join(root, 'scripts', 'smoke-packaged-runtime.mjs'), 'utf8');

    expect(pkg.devDependencies.electron).toBe('43.8.6');
    expect(lock.packages?.['']?.devDependencies?.electron).toBe('43.8.6');
    expect(lock.packages?.['node_modules/electron']?.version).toBe('43.8.6');
    expect(smoke).toContain('const expectedElectronVersion = sourcePackage.devDependencies?.electron;');
    expect(smoke).toContain('electron: process.versions.electron');
    expect(smoke).toContain('runtime.electron !== expectedElectronVersion');
  });

  it('ships only the EVE-Al contestant files, never its answer keys or scoring tools', () => {
    const builder = yamlFile('electron-builder.yml');
    const entry = (builder.extraResources ?? []).find((item: any) => item.from === 'eveal');
    expect(entry).toMatchObject({ to: 'eveal' });
    expect(entry.filter).toEqual(expect.arrayContaining(['!**/reviewer/**', '!tools/**']));
    const files = (readdirSync(path.join(root, 'eveal'), { recursive: true, withFileTypes: true }) as any[])
      .filter(item => item.isFile())
      .map(item => path.relative(path.join(root, 'eveal'), path.join(item.parentPath, item.name)).split(path.sep).join('/'));
    expect(files).toContain('EVEAL.md');
    expect(files.filter(name => /(^|\/)reviewer(\/|$)/i.test(name))).toEqual([]);
    for (const name of files) {
      expect(name, name).toMatch(/^(?:EVEAL\.md$|tasks\/|corpus\/|fixtures\/|runs\/[A-Z-]+\.template\.json$)/);
    }
    const packagedRuntime = readFileSync(path.join(root, 'scripts', 'smoke-packaged-runtime.mjs'), 'utf8');
    expect(packagedRuntime).toContain('Packaged EVE-Al suite contains answer material');
    expect(packagedRuntime).toContain('Packaged EVE-Al file ${name} does not match the source bytes');
  });

  it('keeps common release resources on an explicit ParadigmEve allowlist', () => {
    const builder = yamlFile('electron-builder.yml');
    const packagedRuntime = readFileSync(path.join(root, 'scripts', 'smoke-packaged-runtime.mjs'), 'utf8');
    const packageScript = readFileSync(path.join(root, 'scripts', 'package.mjs'), 'utf8');
    const installerVaultSmoke = readFileSync(path.join(root, 'scripts', 'smoke-windows-installer-vault.mjs'), 'utf8');
    expect((builder.extraResources ?? []).map((entry: any) => entry.from)).toEqual([
      'LICENSE',
      'THIRD-PARTY-NOTICES.txt',
      'node_modules/electron/dist/LICENSE',
      'node_modules/electron/dist/LICENSES.chromium.html',
      'extension',
      'pets',
      'docs/vault',
      'eveal',
      'artwork/icon.png'
    ]);
    expect(builder.extraResources ?? []).toEqual(expect.arrayContaining([
      expect.objectContaining({ from: 'docs/vault', to: 'docs/vault', filter: ['*.md'] })
    ]));
    expect(builder.extraResources ?? []).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ from: expect.stringMatching(/^resources(?:[\\/]|$)/i) })
    ]));
    expect(packagedRuntime).toContain("const sourceVaultDir = path.join(repository, 'docs', 'vault');");
    expect(packagedRuntime).toContain("const packagedVaultDir = path.join(resourcesDir, 'docs', 'vault');");
    expect(packagedRuntime).toContain('Packaged Vault page set');
    expect(packagedRuntime).toContain('does not match the source bytes');
    expect(packageScript).toContain("run(node, ['scripts/audit-locales.mjs', '--strict']);");
    expect(packagedRuntime).toContain("'verify-companion-build.mjs'), '--packaged'");
    expect(packageScript).toContain("const smokeArgs = ['scripts/smoke-packaged-runtime.mjs', '--platform', platform, '--arch', arch];");
    expect(packageScript).toContain("smokeArgs.push('--require-contained-programs')");
    expect(packageScript).toContain('run(node, smokeArgs);');
    expect(packageScript).toContain("run(node, ['scripts/prepare-transcription-runtime.mjs', ...targetArgs]);");
    expect(builder.win.extraResources).toEqual(expect.arrayContaining([
      expect.objectContaining({
        from: 'resources/packaging/transcription/win32/${arch}/transcription-engine',
        to: 'transcription-engine'
      })
    ]));
    expect(packagedRuntime).toContain("'transcription-engine/runtime/python.exe'");
    expect(packagedRuntime).toContain("required('transcription-engine/UNAVAILABLE.txt')");
    expect(packagedRuntime).toContain('transcription-python-ok');
    expect(packagedRuntime).toContain("whisper-cli.exe");
    expect(packageScript).toContain("scripts/smoke-windows-installer-vault.mjs");
    expect(packageScript).toContain("`ParadigmEve-Windows-${arch}${artifactSuffix}.exe`");
    expect(installerVaultSmoke).toContain("arch === 'x64' ? 'app-64.7z' : 'app-arm64.7z'");
    expect(installerVaultSmoke).toContain('$PLUGINSDIR\\\\${appArchiveName}');
    expect(installerVaultSmoke).toContain("'resources\\\\docs\\\\vault\\\\*.md'");
    expect(installerVaultSmoke).toContain('Installer Vault page set');
    expect(installerVaultSmoke).toContain('does not match source bytes');
  });

  it('packages the %how Vault with current Thread and Quilt vocabulary', () => {
    const vault = path.join(root, 'docs', 'vault');
    const manual = readdirSync(vault)
      .filter((name) => name.endsWith('.md'))
      .map((name) => readFileSync(path.join(vault, name), 'utf8'))
      .join('\n');

    expect(manual).toContain('`%thread`');
    expect(manual).toContain('`#quilt`');
    expect(manual).toContain('Quilt');
    expect(manual).toContain('legacy `collections`/`collectionIds` field names internally');
    expect(manual).toContain('Dynamic Skills and local transcription');
    expect(manual).toContain('reusable procedures selected by semantic relevance');
    expect(manual).toContain('microphone and system audio as separate tracks');
    expect(manual).toContain('GPU acceleration is a live capability');
  });

  it('grants sandbox read access only to the Windows install tree and fails on ACL errors', () => {
    const config = yamlFile('electron-builder.yml');
    const installer = readFileSync(path.join(root, 'scripts/windows-installer-acl.nsh'), 'utf8');
    const selfReinstall = readFileSync(path.join(root, 'scripts/windows-self-reinstall.ps1'), 'utf8');
    expect(config.nsis.include).toBe('scripts/windows-installer-acl.nsh');
    expect(config.nsis.runAfterFinish).toBe(true);
    // Per-install LAN identity lives in OS-protected userData. Updating/reinstalling the app must
    // not silently rotate that fingerprint by deleting the secret store.
    expect(config.nsis.deleteAppDataOnUninstall).toBe(false);
    expect(installer).toContain('SetFont "Segoe UI" 10');
    expect(installer).toContain('nsExec::ExecToStack `"$SYSDIR\\icacls.exe"');
    expect(installer).not.toContain('ExecWait \'"$SYSDIR\\icacls.exe"');
    // 2026-10-12: an install that had landed in %APPDATA%\paradigmeve let the next update's old
    // uninstaller delete the user's archive. One install folder, and never one that holds data.
    expect(config.nsis.allowToChangeInstallationDirectory).toBe(false);
    const unsafe = installer.slice(installer.indexOf('!macro ParadigmEveUnsafeDir'), installer.indexOf('!macroend', installer.indexOf('!macro ParadigmEveUnsafeDir')));
    for (const marker of ['state', 'sessions', 'archive']) expect(unsafe).toContain(`\${FileExists} "\${DIR}\\${marker}\\*.*"`);
    expect(unsafe).toContain('StrLen $R8 "$APPDATA\\paradigmeve"');
    const unInit = installer.slice(installer.indexOf('!macro customUnInit'), installer.indexOf('!macro customInit'));
    expect(unInit).toMatch(/!insertmacro ParadigmEveUnsafeDir "\$INSTDIR" \$0\s+\$\{If\} \$0 == "1"[\s\S]*?SetErrorLevel 2\s+Quit/);
    const guardedInit = installer.slice(installer.indexOf('!macro customInit'), installer.indexOf('!macro customInstall'));
    expect(guardedInit).toContain('ReadRegStr $1 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString');
    expect(guardedInit).toContain('ReadRegStr $1 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation');
    expect(guardedInit).toContain('DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"');
    // The forced folder comes after the unsafe-registration check and before anything uses $INSTDIR.
    const forced = guardedInit.indexOf('StrCpy $INSTDIR "$LOCALAPPDATA\\Programs\\${APP_FILENAME}"');
    expect(forced).toBeGreaterThan(guardedInit.indexOf('DeleteRegKey HKCU "${UNINSTALL_REGISTRY_KEY}"'));
    expect(forced).toBeLessThan(guardedInit.indexOf('${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"'));
    expect(installer).not.toMatch(/RMDir|Delete "/);
    expect(installer).toContain('!macro customInit');
    expect(installer).toContain('!macro customInstall');
    expect(installer).toContain('${FileExists} "$INSTDIR\\${APP_EXECUTABLE_FILENAME}"');
    expect(installer).toContain('Var ParadigmEveHadExistingInstall');
    expect(installer).toContain('StrCpy $ParadigmEveHadExistingInstall "1"');
    expect(installer).toContain('nsExec::ExecToStack');
    expect(installer).toContain('"$SYSDIR\\icacls.exe" "$INSTDIR" /grant "*S-1-15-2-2:(OI)(CI)(RX)"');
    expect(installer).toContain('${If} ${Errors}');
    expect(installer).toContain('${If} $0 != 0');
    expect(installer).toContain('SetErrorLevel 2');
    expect(installer).toContain('Abort "Windows could not set the folder access needed');
    expect(installer).toContain('CreateDirectory "$APPDATA\\ParadigmEve"');
    expect(installer).toContain('FileOpen $2 "$APPDATA\\ParadigmEve\\install-path.txt" w');
    expect(installer).toContain('FileWrite $2 "$INSTDIR\\${APP_EXECUTABLE_FILENAME}$\\r$\\n"');
    expect(selfReinstall).toContain("Join-Path $env:APPDATA 'ParadigmEve\\install-path.txt'");
    expect(selfReinstall.indexOf("ParadigmEve\\install-path.txt")).toBeLessThan(
      selfReinstall.indexOf("Programs\\ParadigmEve\\ParadigmEve.exe")
    );
    expect(selfReinstall).toContain('[IO.Path]::GetFullPath($recorded)');
    expect(selfReinstall).toContain("[IO.Path]::GetFileName($candidate) -ine 'ParadigmEve.exe'");
    expect(installer).toContain('!macro customFinishPage');
    expect(installer).toContain('${IfNot} ${Silent}');
    expect(installer).toContain('SetAutoClose true');
    expect(installer).toContain('HideWindow');
    expect(installer).toContain('${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"');
    expect(installer).toContain('StrCpy $1 "--updated --background --preserve-chatgpt-tabs"');
    expect(installer).toContain('${elseIf} $ParadigmEveHadExistingInstall == "1"');
    expect(installer).toContain('StrCpy $1 "--background --preserve-chatgpt-tabs"');
    expect(installer).toContain('StrCpy $1 ""');
    expect(installer).not.toContain('--connect-on-start');
    // A silent install run from inside ParadigmEve force-closes its own caller. The installer must
    // bring back an app it closed itself, but never second-guess the updater's --updated handoff or
    // double-launch next to electron-builder's --force-run path.
    const init = installer.slice(installer.indexOf('!macro customInit'), installer.indexOf('!macro customInstall'));
    expect(init).toContain('StrCpy $ParadigmEveWasRunning "0"');
    expect(init).toMatch(/\$\{If\} \$\{Silent\}\s+nsExec::Exec [^\n]*Get-CimInstance -ClassName Win32_Process[^\n]*\$\$_\.Path -ieq '\$INSTDIR\\\$\{APP_EXECUTABLE_FILENAME\}'/);
    expect(init.indexOf('StrCpy $ParadigmEveWasRunning "1"')).toBeGreaterThan(init.indexOf('nsExec::Exec'));
    const launch = installer.slice(installer.indexOf('StrCpy $ParadigmEveLaunchAfterInstall "0"'), installer.indexOf('!macro customFinishPage'));
    expect(launch).toMatch(
      /\$\{IfNot\} \$\{Silent\}\s+StrCpy \$ParadigmEveLaunchAfterInstall "1"[\s\S]*?\$\{ElseIf\} \$ParadigmEveWasRunning == "1"\s+\$\{AndIfNot\} \$\{isUpdated\}\s+\$\{AndIfNot\} \$\{isForceRun\}\s+StrCpy \$ParadigmEveLaunchAfterInstall "1"\s+\$\{EndIf\}\s+\$\{If\} \$ParadigmEveLaunchAfterInstall == "1"/
    );
    expect(launch.indexOf('${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"')).toBeGreaterThan(
      launch.indexOf('${If} $ParadigmEveLaunchAfterInstall == "1"')
    );
    expect(launch.match(/ExecShellAsUser/g)).toHaveLength(1);
    expect(installer).not.toContain('MUI_PAGE_FINISH');
    expect(installer).not.toMatch(/\/(?:reset|remove|T)\b/i);
    expect(installer).not.toMatch(/(?:no-sandbox|disable-gpu-sandbox)/i);
    expect(selfReinstall).toContain('[int]$RetrySeconds = 30');
    expect(selfReinstall).toContain('[int]$RecoverySeconds = 120');
    expect(selfReinstall).toContain('[switch]$SilentNoFocus');
    expect(selfReinstall).toContain("Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -WindowStyle Hidden");
    expect(selfReinstall).toContain('if ($SilentNoFocus) {');
    expect(selfReinstall).toContain("@('--background', '--connect-on-start', '--preserve-chatgpt-tabs')");
    expect(selfReinstall).not.toContain("@('--connect-on-start', '--recover-companion-browser')");
    expect(selfReinstall).toContain('/recovery');
    expect(selfReinstall).toContain('$recovery.ready -eq $true');
    expect(selfReinstall).toContain("$snapshot -match 'Installation Complete'");
    expect(selfReinstall).toContain("HasButton([uint32]$installerProcess.Id, 'Close')");
    expect(selfReinstall).not.toContain('Test-BridgeHello');
  });

  it('ships deterministic premium ParadigmEve artwork for the assisted NSIS installer', () => {
    const config = yamlFile('electron-builder.yml');
    expect(config.nsis.oneClick).toBe(false);
    expect(config.win.icon).toBe('build/icon.ico');
    expect(config.nsis.installerIcon).toBe('build/icon.ico');
    expect(config.nsis.uninstallerIcon).toBe('build/icon.ico');
    expect(config.nsis.installerHeader).toBe('build/installer-art/goddess-header.bmp');
    expect(config.nsis.installerSidebar).toBe('build/installer-art/goddess-sidebar.bmp');
    expect(config.nsis.uninstallerSidebar).toBe('build/installer-art/goddess-uninstaller-sidebar.bmp');

    const packageScript = readFileSync(path.join(root, 'scripts', 'package.mjs'), 'utf8');
    expect(packageScript).toContain("if (platform === 'win32') run(node, ['scripts/make-installer-art.mjs']);");

    const iconScript = readFileSync(path.join(root, 'scripts', 'make-icon.mjs'), 'utf8');
    expect(iconScript).toContain("path.join(root, 'artwork', 'icon.png')");
    expect(iconScript).toContain("writeFileSync(path.join(root, 'build', 'icon.ico'), encodeIco(icoImages))");
    expect(iconScript).toContain("writeFileSync(path.join(iconsDir, `icon${size}.png`), await windowsPngFor(size))");

    const generated = spawnSync(process.execPath, ['scripts/make-installer-art.mjs'], {
      cwd: root,
      encoding: 'utf8'
    });
    expect(generated.status, generated.stderr || generated.stdout).toBe(0);

    const expected = [
      ['build/installer-art/goddess-header.bmp', 150, 57],
      ['build/installer-art/goddess-sidebar.bmp', 164, 314],
      ['build/installer-art/goddess-uninstaller-sidebar.bmp', 164, 314]
    ] as const;
    for (const [file, width, height] of expected) {
      expect(bitmapInfo(file)).toEqual({
        signature: 'BM',
        fileSize: bitmapInfo(file).actualSize,
        dataOffset: 54,
        dibSize: 40,
        width,
        height,
        planes: 1,
        bitsPerPixel: 24,
        compression: 0,
        actualSize: bitmapInfo(file).actualSize
      });
    }

    const check = spawnSync(process.execPath, ['scripts/make-installer-art.mjs', '--check'], {
      cwd: root,
      encoding: 'utf8'
    });
    expect(check.status, check.stderr || check.stdout).toBe(0);
  });

  it('assembles every platform artifact in the reusable release workflow', () => {
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');
    const parsed = yamlFile('.github/workflows/release.yml');
    expect(parsed.jobs.package.strategy.matrix).toBe('${{ fromJSON(needs.plan.outputs.matrix) }}');
    expect(parsed.jobs.package.needs).toBe('plan');
    const matrix = packageMatrix(selectedPlatforms({})).include;
    expect(matrix).toHaveLength(6);
    expect(matrix).toEqual([
      {
        name: 'Windows x64', platform: 'win32', arch: 'x64', runner: 'windows-2025',
        script: 'dist:x64', artifact: 'package-windows-x64', files: 'release/ParadigmEve-Windows-x64-debug.exe'
      },
      {
        name: 'Windows arm64', platform: 'win32', arch: 'arm64', runner: 'windows-11-arm',
        script: 'dist:arm64', artifact: 'package-windows-arm64', files: 'release/ParadigmEve-Windows-arm64-debug.exe'
      },
      {
        name: 'macOS x64', platform: 'darwin', arch: 'x64', runner: 'macos-15-intel',
        script: 'dist:mac:x64', artifact: 'package-macos-x64',
        files: 'release/ParadigmEve-macOS-x64-debug.dmg\nrelease/ParadigmEve-macOS-x64-debug.zip'
      },
      {
        name: 'macOS arm64', platform: 'darwin', arch: 'arm64', runner: 'macos-15',
        script: 'dist:mac:arm64', artifact: 'package-macos-arm64',
        files: 'release/ParadigmEve-macOS-arm64-debug.dmg\nrelease/ParadigmEve-macOS-arm64-debug.zip'
      },
      {
        name: 'Linux x64', platform: 'linux', arch: 'x64', runner: 'ubuntu-24.04',
        script: 'dist:linux:x64', artifact: 'package-linux-x64',
        files: 'release/ParadigmEve-Linux-x64-debug.AppImage\nrelease/ParadigmEve-Linux-x64-debug.deb'
      },
      {
        name: 'Linux arm64', platform: 'linux', arch: 'arm64', runner: 'ubuntu-24.04-arm',
        script: 'dist:linux:arm64', artifact: 'package-linux-arm64',
        files: 'release/ParadigmEve-Linux-arm64-debug.AppImage\nrelease/ParadigmEve-Linux-arm64-debug.deb'
      }
    ]);
    expect(parsed.jobs.package['runs-on']).toBe('${{ matrix.runner }}');
    expect(workflow).toContain('name: paradigmeve-candidate-${{ github.run_id }}');
    expect(workflow).toContain('Install generated DEB on target distro');
    expect(workflow).toContain('Launch installed DEB normally under Xvfb');
    expect(workflow).toContain('CLF_DEBUG=1 timeout --signal=TERM --kill-after=5s 12s xvfb-run -a /usr/bin/paradigmeve');
    expect(workflow).toContain('Execute generated static-runtime AppImage');
    expect(workflow).toContain('Verify generated macOS archives');
    expect(workflow).toContain('hdiutil verify "$dmg"');
    expect(workflow).toContain('codesign --display --verbose=4 "$dmg" >dmg-codesign.log 2>&1');
    expect(workflow).toContain('dmg_codesign_status=$?');
    expect(workflow).toContain("grep -Eqi 'code object is not signed( at all)?' dmg-codesign.log");
    expect(workflow).toContain('test -L "$mount_dir/Applications"');
    expect(workflow).toContain('test "$(readlink "$mount_dir/Applications")" = /Applications');
    expect(workflow).toContain('ditto -x -k "$zip" "$zip_dir"');
    expect(workflow).toContain("node scripts/smoke-macos-bundle.mjs '${{ matrix.arch }}' \"$mount_dir/ParadigmEve.app\"");
    expect(workflow).toContain("node scripts/smoke-macos-bundle.mjs '${{ matrix.arch }}' \"$zip_dir/ParadigmEve.app\"");
    expect(workflow).toContain('Audit packaged macOS bundle metadata and Mach-O payloads');
    expect(workflow).toContain('node scripts/smoke-macos-bundle.mjs ${{ matrix.arch }}');
    expect(workflow).toContain('Launch packaged macOS app normally');
    expect(workflow).toContain('node scripts/smoke-macos-gui.mjs ${{ matrix.arch }}');
    expect(workflow).toContain('architecture: ${{ matrix.arch }}');

    const macGui = workflow.slice(
      workflow.indexOf('      - name: Launch packaged macOS app normally'),
      workflow.indexOf('      - name: Install generated DEB on target distro')
    );
    expect(macGui).toContain('node scripts/smoke-macos-gui.mjs ${{ matrix.arch }}');
    expect(macGui).not.toContain('ELECTRON_RUN_AS_NODE');

    const macGuiScript = readFileSync(path.join(root, 'scripts', 'smoke-macos-gui.mjs'), 'utf8');
    expect(macGuiScript).toContain("CLF_DEBUG: '1'");
    expect(macGuiScript).toContain("output.includes('[info] app started')");
    expect(macGuiScript).toContain("output.includes('[info] window loaded')");
    expect(macGuiScript).toContain("output.includes('[info] renderer state ready')");
    expect(macGuiScript).toContain("output.includes('[error] window failed to load')");
    expect(macGuiScript).toContain("output.includes('[error] renderer:')");
    expect(macGuiScript).toContain('minimumSurvivalMs = 10_000');
    expect(macGuiScript).toContain('startupDeadlineMs = 15_000');
    expect(macGuiScript).toContain("child.kill('SIGTERM')");
    expect(macGuiScript).toContain("child.kill('SIGKILL')");
    expect(macGuiScript).not.toContain('ELECTRON_RUN_AS_NODE');

    const debGui = workflow.slice(
      workflow.indexOf('      - name: Launch installed DEB normally under Xvfb'),
      workflow.indexOf('      - name: Execute generated static-runtime AppImage')
    );
    expect(workflow).toContain('sudo apt-get install -y --no-install-recommends xvfb xauth');
    expect(workflow).toContain("grep -Fxq 'Name=ParadigmEve' \"$desktop\"");
    expect(workflow).toContain("grep -Fxq 'Icon=paradigmeve' \"$desktop\"");
    expect(debGui).toContain('deb_smoke_root="$(mktemp -d)"');
    // Same shape the AppImage smoke below is held to: the teardown may retry, and may fail,
    // but it may never decide the step. Only the assertions under it do that.
    expect(debGui).toContain('cleanup_path_with_retries()');
    expect(debGui).toContain("trap 'cleanup_path_with_retries \"$deb_smoke_root\"' EXIT");
    expect(debGui).toContain('rm -rf "$target" 2>/dev/null || true');
    expect(debGui).toContain('HOME="$deb_smoke_root/home"');
    expect(debGui).toContain('XDG_CONFIG_HOME="$deb_smoke_root/config"');
    expect(debGui).toContain('XDG_CACHE_HOME="$deb_smoke_root/cache"');
    expect(debGui).toContain('XDG_DATA_HOME="$deb_smoke_root/data"');
    expect(debGui).toContain('XDG_STATE_HOME="$deb_smoke_root/state"');
    expect(debGui).toContain('xvfb-run -a /usr/bin/paradigmeve');
    expect(debGui).toContain('--kill-after=5s 12s');
    expect(debGui).toContain("grep -Fq '[info] app started' deb-gui.log");
    expect(debGui).toContain("grep -Fq '[info] window loaded' deb-gui.log");
    expect(debGui).toContain("grep -Fq '[info] renderer state ready' deb-gui.log");
    expect(debGui).toContain("grep -Fq '[error] window failed to load' deb-gui.log");
    expect(debGui).toContain("grep -Fq '[error] renderer:' deb-gui.log");
    expect(debGui).not.toContain('ELECTRON_RUN_AS_NODE');

    const appImageGui = workflow.slice(
      workflow.indexOf('      - name: Execute generated static-runtime AppImage'),
      workflow.indexOf('      - name: Upload package artifacts')
    );
    expect(appImageGui).toContain('xvfb-run -a "$appimage"');
    expect(appImageGui).toContain('normal_smoke_root="$(mktemp -d)"');
    expect(appImageGui).toContain('fallback_smoke_root="$(mktemp -d)"');
    // Same rule as the DEB smoke: a browser woken during startup may still be writing into the
    // profile, so teardown retries and may fail, but never decides the step.
    expect(appImageGui).toContain('cleanup_path_with_retries()');
    expect(appImageGui).toContain('for target in "$fake_bin" "$normal_smoke_root" "$fallback_smoke_root"; do');
    expect(appImageGui).toContain('rm -rf "$target" 2>/dev/null || true');
    expect(appImageGui).not.toMatch(/^\s*rm -rf "\$fake_bin"/m);
    expect(appImageGui).toContain('HOME="$smoke_root/home"');
    expect(appImageGui).toContain('XDG_CONFIG_HOME="$smoke_root/config"');
    expect(appImageGui).toContain('XDG_CACHE_HOME="$smoke_root/cache"');
    expect(appImageGui).toContain('XDG_DATA_HOME="$smoke_root/data"');
    expect(appImageGui).toContain('XDG_STATE_HOME="$smoke_root/state"');
    expect(appImageGui).toContain("printf '#!/bin/sh\\nexit 1\\n' > \"$fake_bin/unshare\"");
    expect(appImageGui).toContain('PATH="$launch_path"');
    expect(appImageGui).toContain('CLF_DEBUG=1 timeout --signal=TERM --kill-after=5s 12s xvfb-run -a "$appimage" >"$log"');
    expect(appImageGui).toContain("grep -Fq '[info] app started' \"$log\"");
    expect(appImageGui).toContain("grep -Fq '[info] window loaded' \"$log\"");
    expect(appImageGui).toContain("grep -Fq '[info] renderer state ready' \"$log\"");
    expect(appImageGui).toContain("grep -Fq '[error] window failed to load' \"$log\"");
    expect(appImageGui).toContain("grep -Fq '[error] renderer:' \"$log\"");
    expect(appImageGui).toContain('run_appimage_smoke normal "$normal_smoke_root" "$PATH" appimage-normal-gui.log');
    expect(appImageGui).toContain('run_appimage_smoke forced-fallback "$fallback_smoke_root" "$fake_bin:$PATH" appimage-fallback-gui.log');
    expect(appImageGui.replace(/^\s*#.*$/gm, '')).not.toContain('ELECTRON_RUN_AS_NODE');
  });

  it('only reports renderer readiness after the initial state snapshot has completed', () => {
    const ipc = readFileSync(path.join(root, 'src', 'main', 'ipc.ts'), 'utf8');
    const handler = ipc.indexOf("handle('state:get', async () => {");
    const state = ipc.indexOf('const state = await buildState();', handler);
    const ready = ipc.indexOf("logInfo('renderer state ready');", state);
    const returned = ipc.indexOf('return state;', ready);

    expect(handler).toBeGreaterThan(-1);
    expect(state).toBeGreaterThan(handler);
    expect(ready).toBeGreaterThan(state);
    expect(returned).toBeGreaterThan(ready);
  });

  it('keeps a losing second instance out of the async primary bootstrap', () => {
    const main = readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
    const canonicalUserData = main.indexOf("app.setPath('userData', path.join(app.getPath('appData'), 'ParadigmEve'));");
    const lock = main.indexOf('const hasSingleInstanceLock = app.requestSingleInstanceLock();');
    const losingBranch = main.indexOf('if (!hasSingleInstanceLock) {', lock);
    const markQuitting = main.indexOf('quitting = true;', losingBranch);
    const ready = main.indexOf('void app.whenReady().then(async () => {', losingBranch);
    const readyGuard = main.indexOf('if (!shouldBeginAppBootstrap(hasSingleInstanceLock, quitting)) return;', ready);
    const firstSharedStateRead = main.indexOf("const userData = app.getPath('userData');", ready);

    expect(canonicalUserData).toBeGreaterThan(-1);
    expect(canonicalUserData).toBeLessThan(lock);
    expect(lock).toBeGreaterThan(-1);
    expect(losingBranch).toBeGreaterThan(lock);
    expect(markQuitting).toBeGreaterThan(losingBranch);
    expect(markQuitting).toBeLessThan(ready);
    expect(readyGuard).toBeGreaterThan(ready);
    expect(readyGuard).toBeLessThan(firstSharedStateRead);
    expect(main).toContain('appDataPath: userData');
    expect(main).toContain('installationPath: installationDirectory');
    expect(main).toContain('initConfigPath(userData);');
    expect(main).not.toContain("freshRoots: [");

    const beforeQuit = main.indexOf("app.on('before-quit', () => {");
    const beforeQuitOwner = main.indexOf('if (!ownsAppRuntime(hasSingleInstanceLock)) return;', beforeQuit);
    const beforeQuitMutation = main.indexOf('quitting = true;', beforeQuit);
    const windowAllClosed = main.indexOf("app.on('window-all-closed', () => {");
    const windowAllOwner = main.indexOf('if (!ownsAppRuntime(hasSingleInstanceLock)) return;', windowAllClosed);
    const approvalOwnerClose = main.indexOf('if (isClosingNativeApprovalOwner()) return;', windowAllClosed);
    const windowAllConfig = main.indexOf('getConfig().ui.minimizeToTray', windowAllClosed);
    const willQuit = main.indexOf("app.on('will-quit', (event) => {");
    const willQuitOwner = main.indexOf('if (!ownsAppRuntime(hasSingleInstanceLock)) return;', willQuit);
    const preventDefault = main.indexOf('event.preventDefault();', willQuit);

    expect(beforeQuitOwner).toBeGreaterThan(beforeQuit);
    expect(beforeQuitOwner).toBeLessThan(beforeQuitMutation);
    expect(windowAllOwner).toBeGreaterThan(windowAllClosed);
    expect(approvalOwnerClose).toBeGreaterThan(windowAllOwner);
    expect(approvalOwnerClose).toBeLessThan(windowAllConfig);
    expect(willQuitOwner).toBeGreaterThan(willQuit);
    expect(willQuitOwner).toBeLessThan(preventDefault);
  });

  it('applies the persisted native theme before the first packaged BrowserWindow can be created', () => {
    const main = readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
    const ready = main.indexOf('void app.whenReady().then(async () => {');
    const loadConfig = main.indexOf('await loadConfig();', ready);
    const theme = main.indexOf('nativeTheme.themeSource = getConfig().ui.theme;', loadConfig);
    const enableActivation = main.indexOf('windowActivation.enable();', theme);
    const firstWindowRequest = main.indexOf('windowActivation.request();', enableActivation);

    expect(ready).toBeGreaterThan(-1);
    expect(loadConfig).toBeGreaterThan(ready);
    expect(theme).toBeGreaterThan(loadConfig);
    expect(enableActivation).toBeGreaterThan(theme);
    expect(firstWindowRequest).toBeGreaterThan(enableActivation);

    const ipc = readFileSync(path.join(root, 'src', 'main', 'ipc.ts'), 'utf8');
    const save = ipc.indexOf("handle('settings:save', async (payload) => {");
    const liveTheme = ipc.indexOf('nativeTheme.themeSource = next.ui.theme;', save);
    const background = ipc.indexOf("getWindow()?.setBackgroundColor(next.ui.theme === 'dark' ? '#0e0e11' : '#ffffff');", liveTheme);
    expect(save).toBeGreaterThan(-1);
    expect(liveTheme).toBeGreaterThan(save);
    expect(background).toBeGreaterThan(liveTheme);
  });

  it('uses Noble-compatible Linux packages and a FUSE-independent AppImage runtime', () => {
    const builder = yamlFile('electron-builder.yml');
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    const iconScript = readFileSync(path.join(root, 'scripts', 'make-icon.mjs'), 'utf8');
    expect(builder.toolsets.appimage).toBe('1.0.3');
    expect(builder.linux.artifactName).toBe('ParadigmEve-Linux-${env.COS_PACKAGE_ARCH}${env.PARADIGMEVE_ARTIFACT_FLAVOR_SUFFIX}.${ext}');
    expect(builder.deb.depends).toContain('libgtk-3-0 | libgtk-3-0t64');
    expect(builder.deb.depends).toContain('libatspi2.0-0 | libatspi2.0-0t64');
    expect(builder.appId).toBe('com.paradigmeve.app');
    expect(builder.linux.executableName).toBe('paradigmeve');
    expect(builder.linux.syncDesktopName).toBe(true);
    expect(builder.linux.maintainer).toMatch(/^ParadigmEve private build <[^>]+@users\.noreply\.github\.com>$/);
    expect(pkg.desktopName).toBe('com.paradigmeve.app.desktop');
    expect(pkg).not.toHaveProperty('homepage');
    expect(iconScript).toContain("build', 'icon.png'), await windowsPngFor(1024)");

    const main = readFileSync(path.join(root, 'src', 'main', 'index.ts'), 'utf8');
    expect(main).toContain("if (process.platform === 'win32')");
    expect(main).toContain('const brandedPath = connectorIconPath();');
    expect(main).toContain("source.resize({ width: 16, height: 16, quality: 'best' })");
    expect(main).toContain("source.resize({ width: 32, height: 32, quality: 'best' })");

    const packageScript = readFileSync(path.join(root, 'scripts', 'package.mjs'), 'utf8');
    expect(packageScript).toContain('COS_PACKAGE_ARCH: arch');
    const releaseWorkflow = readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');
    expect(releaseWorkflow).toContain('HOME="$deb_smoke_root/home"');
    expect(releaseWorkflow).toContain('HOME="$smoke_root/home"');
    expect(releaseWorkflow).toContain('PATH="$launch_path"');
    expect(releaseWorkflow).toContain('run_appimage_smoke normal "$normal_smoke_root" "$PATH" appimage-normal-gui.log');
    expect(releaseWorkflow).toContain('run_appimage_smoke forced-fallback "$fallback_smoke_root" "$fake_bin:$PATH" appimage-fallback-gui.log');
    expect(releaseWorkflow).toContain('CLF_DEBUG=1 timeout --signal=TERM --kill-after=5s 12s xvfb-run -a "$appimage" >"$log"');
    expect(releaseWorkflow).toContain('CLF_DEBUG=1 timeout --signal=TERM --kill-after=5s 12s xvfb-run -a /usr/bin/paradigmeve');
    expect(releaseWorkflow).toContain("grep -Fq '[info] app started' \"$log\"");
    expect(releaseWorkflow).toContain("grep -Fq '[info] window loaded' \"$log\"");
    expect(releaseWorkflow).toContain("test \"$(dpkg-deb --field \"$deb\" Package)\" = paradigmeve");
    expect(releaseWorkflow).toContain("test \"$(dpkg-deb --field \"$deb\" Version)\" = \"$(node -p \"require('./package.json').version\")\"");
    expect(releaseWorkflow).toContain('expected_deb_arch=amd64');
    expect(releaseWorkflow).toContain("dpkg-query -W -f='${Status}\\n' paradigmeve");
    expect(releaseWorkflow).toContain('desktop=/usr/share/applications/com.paradigmeve.app.desktop');
    expect(releaseWorkflow).toContain("grep -Fxq 'StartupWMClass=com.paradigmeve.app' \"$desktop\"");
    expect(releaseWorkflow).toContain('test -L /usr/bin/paradigmeve');
    expect(releaseWorkflow).toContain('installed_executable="$(readlink -f /usr/bin/paradigmeve)"');
    expect(releaseWorkflow).toContain('test -x "$installed_executable"');
    expect(releaseWorkflow).toContain('dpkg-query -S "$installed_executable"');
    expect(releaseWorkflow).toContain("node scripts/smoke-packaged-runtime.mjs --platform linux --arch '${{ matrix.arch }}' --root \"$(dirname \"$installed_executable\")\"");
    expect(releaseWorkflow).toContain('node scripts/smoke-macos-gui.mjs ${{ matrix.arch }}');

    const appImageSection = releaseWorkflow.slice(
      releaseWorkflow.indexOf('      - name: Execute generated static-runtime AppImage'),
      releaseWorkflow.indexOf('      - name: Upload package artifacts')
    );
    expect(appImageSection.replace(/^\s*#.*$/gm, '')).not.toContain('ELECTRON_RUN_AS_NODE');

    // The user-facing platform notes live in the setup guide; the README is the product front page.
    const setup = readFileSync(path.join(root, 'docs', 'setup.md'), 'utf8');
    const security = readFileSync(path.join(root, 'SECURITY.md'), 'utf8');
    const notes = currentReleaseNotes();
    for (const document of [setup, security, notes]) {
      expect(document).toContain('--no-sandbox');
      expect(document).toMatch(/unprivileged user namespaces/i);
    }
  });

  it('refuses the static launcher fallback before starting the packaged Linux app', () => {
    const main = readFileSync(path.join(root, 'src/main/index.ts'), 'utf8');
    const guard = main.indexOf("process.platform === 'linux' && app.isPackaged && app.commandLine.hasSwitch('no-sandbox')");
    expect(guard).toBeGreaterThan(-1);
    expect(main.indexOf('process.exit(78)', guard)).toBeGreaterThan(guard);
    expect(main.indexOf('process.exit(78)', guard)).toBeLessThan(main.indexOf('new BrowserWindow('));
    const workflow = readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
    expect(workflow).toContain('if [ "$label" = forced-fallback ] || ! unshare -Ur true');
    expect(workflow).toContain('test "$status" -eq 78');
    expect(workflow).toContain("grep -Fq 'ParadigmEve refused unsandboxed startup'");
    // Read the shipped template rather than requiring app-builder-lib to render it. The
    // assertions below are on the template's own text, so loading that dependency graph buys
    // no coverage and is the reason this case could hit the global 30s timeout under full-suite
    // contention while passing in about 1.5s alone.
    const source = readFileSync(
      path.join(root, 'node_modules', 'app-builder-lib', 'out', 'targets', 'appimage', 'appImageUtil.js'),
      'utf8'
    );

    expect(source).toContain('HAVE_NO_SANDBOX=0');
    expect(source).toContain('if [ "$arg" = --no-sandbox ] ; then');
    expect(source).toContain('if [ $HAVE_NO_SANDBOX -eq 0 ] && ! unshare -Ur true 2>/dev/null ; then');
    expect(source).toContain('NO_SANDBOX=(--no-sandbox)');
    expect(source).toContain('exec "$BIN" "\\${NO_SANDBOX[@]}" "\\${args[@]}"');
  });

  it('pins the current macOS release to unsigned thin native bundles with explicit metadata checks', () => {
    const builder = yamlFile('electron-builder.yml');
    const macSmoke = readFileSync(path.join(root, 'scripts', 'smoke-macos-bundle.mjs'), 'utf8');
    expect(builder.mac.identity).toBeNull();
    expect(builder.mac.notarize).toBe(false);
    expect(builder.appId).toBe('com.paradigmeve.app');
    expect(builder.mac.category).toBe('public.app-category.developer-tools');
    expect(builder.mac.minimumSystemVersion).toBe('13.0');
    expect(builder.mac.artifactName).toBe('ParadigmEve-macOS-${arch}${env.PARADIGMEVE_ARTIFACT_FLAVOR_SUFFIX}.${ext}');
    expect(builder.mac.extendInfo.NSUserNotificationAlertStyle).toBe('alert');
    const nativePrep = readFileSync(path.join(root, 'scripts', 'prepare-packaging-native.mjs'), 'utf8');
    expect(nativePrep).toContain("await chmod(path.join(payloadRoot, 'node-pty', 'prebuilds', prebuildDir, 'spawn-helper'), 0o755)");
    for (const marker of [
      "CFBundleIdentifier: 'com.paradigmeve.app'",
      "CFBundleExecutable: 'ParadigmEve'",
      "CFBundleName: 'ParadigmEve'",
      "CFBundleDisplayName: 'ParadigmEve'",
      "CFBundleIconFile: 'icon.icns'",
      'CFBundleShortVersionString: packageVersion',
      'CFBundleVersion: packageVersion',
      "LSApplicationCategoryType: 'public.app-category.developer-tools'",
      "LSMinimumSystemVersion: '13.0'",
      'NSScreenCaptureUsageDescription:',
      "path.join(resources, 'desktop', 'macos-desktop-addon.node')",
      "path.join(resources, 'desktop', 'libcos-desktop.dylib')",
      "path.join(ptyDir, 'spawn-helper')",
      "path.join(nodeModules, 'tree-sitter', 'prebuilds'",
      "path.join(nodeModules, 'tree-sitter-bash', 'prebuilds'",
      "relative of ['tunnel/tunnel-client', 'tunnel/cloudflared', 'rg/rg']",
      "run('lipo', ['-archs', file])",
      "withOtoolSafePath(file, (otoolPath) => run('otool', ['-l', otoolPath]).stdout)",
      'walkFiles(contents)',
      "normalized.includes('.app/Contents/MacOS/')",
      "path.basename(file) === 'chrome_crashpad_handler'",
      "path.basename(file) === 'macos-desktop-addon.node'",
      'desktopPayload ? \'12.3\'',
      'launchedMachOCount < 6',
      "run('plutil', ['-extract', key, 'raw', plist])",
      "run('codesign', ['--display', '--verbose=4', app]",
      "run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app])",
      'assertNoTrustBearingMacCodeSignature(',
      "path.join(contents, '_CodeSignature', 'CodeResources')"
    ]) expect(macSmoke).toContain(marker);
    expect(macSmoke).toContain("requireFile(path.join(resources, 'icon.icns'))");
    expect(macSmoke).toContain("iconBytes.toString('ascii', 0, 4) !== 'icns'");
    const packagedRuntime = readFileSync(path.join(root, 'scripts', 'smoke-packaged-runtime.mjs'), 'utf8');
    expect(packagedRuntime).toContain("for (const dependency of ['node-pty', 'tree-sitter', 'tree-sitter-bash'])");
    expect(packagedRuntime).toContain('directories.length !== 1 || directories[0] !== nativeDir');
    expect(packagedRuntime).toContain("required('desktop/macos-desktop-addon.node')");
    expect(packagedRuntime).toContain("required('desktop/libcos-desktop.dylib')");
    expect(packagedRuntime).toContain("addon.handle('{\"op\":\"warm\"}')");

    const setup = readFileSync(path.join(root, 'docs', 'setup.md'), 'utf8');
    const notes = currentReleaseNotes();
    expect(setup).toContain('macOS 13 Ventura or newer');
    expect(notes).toContain('macOS 13');
    expect(notes).toContain('Ventura or newer');
  });

  it('hides Electron helper parentheses from otool-classic without changing the inspected file', () => {
    const file = '/Applications/ParadigmEve.app/Contents/Frameworks/ParadigmEve Helper (GPU).app/Contents/MacOS/ParadigmEve Helper (GPU)';
    const calls: Array<{ kind: string; args: unknown[] }> = [];
    const result = withOtoolSafePath(
      file,
      (safePath: string) => {
        calls.push({ kind: 'inspect', args: [safePath] });
        expect(path.basename(safePath)).toBe('payload');
        expect(safePath).not.toMatch(/[()]/);
        return 'otool-output';
      },
      {
        tmpdir: '/tmp',
        mkdtempSync: (prefix: string) => {
          calls.push({ kind: 'mkdtemp', args: [prefix] });
          return '/tmp/cos-otool-safe';
        },
        symlinkSync: (target: string, alias: string) => {
          calls.push({ kind: 'symlink', args: [target, alias] });
        },
        rmSync: (target: string, options: unknown) => {
          calls.push({ kind: 'remove', args: [target, options] });
        }
      }
    );

    expect(result).toBe('otool-output');
    const safePrefix = path.join('/tmp', 'cos-otool-');
    const safeDirectory = '/tmp/cos-otool-safe';
    const safePayload = path.join(safeDirectory, 'payload');
    expect(calls).toEqual([
      { kind: 'mkdtemp', args: [safePrefix] },
      { kind: 'symlink', args: [file, safePayload] },
      { kind: 'inspect', args: [safePayload] },
      { kind: 'remove', args: [safeDirectory, { recursive: true, force: true }] }
    ]);
  });

  it('rejects Mach-O payloads whose deployment target exceeds the declared macOS floor', () => {
    const modern = `
Load command 10
      cmd LC_BUILD_VERSION
  cmdsize 32
 platform 1
    minos 11.0
      sdk 15.0
Load command 11
      cmd LC_VERSION_MIN_MACOSX
  cmdsize 16
  version 10.15
      sdk 11.0
`;
    expect(macOSDeploymentTargetsFromOtool(modern)).toEqual(['11.0', '10.15']);
    expect(() => assertCompatibleMacOSDeploymentTargets('good.node', modern, '12.0')).not.toThrow();

    const tooNew = modern.replace('minos 11.0', 'minos 13.0');
    expect(() => assertCompatibleMacOSDeploymentTargets('bad.node', tooNew, '12.0')).toThrow(
      /requires macOS 13\.0, newer than Info\.plist LSMinimumSystemVersion 12\.0/
    );
    expect(() => assertCompatibleMacOSDeploymentTargets('missing.node', 'Load command 1\n cmd LC_SEGMENT_64', '12.0')).toThrow(
      /no macOS deployment target load command/
    );
  });

  it('allows Apple-Silicon ad-hoc signatures but rejects publisher-bearing macOS signatures', () => {
    // The sealed ad-hoc bundle, which is what ships: no Authority, no TeamIdentifier, and the
    // resource envelope its own executables imply.
    expect(() => assertNoTrustBearingMacCodeSignature('adhoc.app', {
      status: 0,
      stdout: '',
      stderr: 'Identifier=com.example\nSignature=adhoc\nTeamIdentifier=not set\n'
    }, true)).not.toThrow();

    expect(() => assertNoTrustBearingMacCodeSignature('developer-id.app', {
      status: 0,
      stdout: '',
      stderr: 'Signature size=9000\nAuthority=Developer ID Application: Example Corp (TEAM123456)\nTeamIdentifier=TEAM123456\n'
    }, true)).toThrow(/trust-bearing code signature/);
    expect(() => assertNoTrustBearingMacCodeSignature('unknown-success.app', {
      status: 0,
      stdout: '',
      stderr: 'Identifier=com.example\n'
    }, true)).toThrow(/trust-bearing code signature/);
    expect(() => assertNoTrustBearingMacCodeSignature('inspection-failed.app', {
      status: null,
      stdout: '',
      stderr: 'codesign was terminated unexpectedly'
    }, true)).toThrow(/inspection failed unexpectedly/);
  });

  /**
   * Issue #66: the shape that shipped twice and would not launch.
   *
   * arm64 Mach-Os are ad-hoc signed by the linker whether anyone asks or not, so a bundle with no
   * CodeResources is one whose executables claim a resource seal the bundle does not have. macOS
   * reads that contradiction as damage — with Gatekeeper assessment already disabled, and no
   * crash report to show for it. This assertion used to *demand* that state, which is why two
   * releases shipped it and nothing caught them.
   */
  it('rejects a bundle whose executables are signed but which has no resource seal', () => {
    expect(() => assertNoTrustBearingMacCodeSignature('linker-signed.app', {
      status: 0,
      stdout: '',
      stderr: 'Identifier=com.example\nSignature=adhoc\nTeamIdentifier=not set\n'
    }, false)).toThrow(/no bundle CodeResources envelope/);

    // "Never signed at all" earns the same refusal. The seal is what macOS needs, and a packaged
    // arm64 app cannot reach that state anyway — the linker signs it regardless.
    expect(() => assertNoTrustBearingMacCodeSignature('unsigned.app', {
      status: 1,
      stdout: '',
      stderr: 'code object is not signed at all'
    }, false)).toThrow(/no bundle CodeResources envelope/);
  });

  it('fails release-existence preflight closed on API errors instead of spending packaging runners', async () => {
    const options = {
      repository: 'owner/repo',
      tag: 'v2.3.1',
      token: 'test-token'
    };
    await expect(assertReleaseAbsent({
      ...options,
      fetchImpl: async () => new Response('', { status: 404 })
    })).resolves.toBeUndefined();
    await expect(assertReleaseAbsent({
      ...options,
      fetchImpl: async () => new Response('{}', { status: 200 })
    })).rejects.toThrow(/already exists/);
    await expect(assertReleaseAbsent({
      ...options,
      fetchImpl: async () => new Response('{"message":"rate limited"}', { status: 403 })
    })).rejects.toThrow(/refusing to assume the release is absent/);
  });

  it('checks macOS on its own schedule and still blocks a release on a macOS pass', () => {
    const ci = yamlFile('.github/workflows/ci.yml');
    const macos = yamlFile('.github/workflows/macos.yml');
    const release = yamlFile('.github/workflows/release.yml');
    const publish = yamlFile('.github/workflows/publish.yml');
    expect(ci.jobs.verify.strategy.matrix.include.map((entry: any) => entry.runner)).toEqual(['windows-2025', 'ubuntu-24.04']);
    expect(macos.on.schedule).toHaveLength(1);
    expect(macos.on).toHaveProperty('workflow_dispatch');
    expect(macos.concurrency['cancel-in-progress']).toBe(false);
    expect(macos.jobs.verify.strategy['fail-fast']).toBe(false);
    expect(macos.jobs.verify.strategy.matrix.include.map((entry: any) => entry.runner)).toEqual(['macos-15', 'macos-15-intel']);
    expect(macos.jobs.verify['runs-on']).toBe('${{ matrix.runner }}');
    expect(macos.jobs.verify).not.toHaveProperty('continue-on-error');
    expect(packageMatrix(PLATFORMS).include.filter((entry: any) => entry.platform === 'darwin').map((entry: any) => entry.runner).sort()).toEqual(['macos-15', 'macos-15-intel']);
    expect(macos.jobs.verify.steps).toEqual(ci.jobs.verify.steps);
    const verify = release.jobs.package.steps.find((step: any) => step.run === 'npm run verify:ci');
    expect(verify).toEqual({ name: 'Verify', run: 'npm run verify:ci' });
    expect(release.jobs.package).not.toHaveProperty('continue-on-error');
    expect(release.jobs.assemble.needs).toContain('package');
    expect(publish.jobs.candidate.uses).toBe('./.github/workflows/release.yml');
    expect(publish.jobs.publish.needs).toEqual(['preflight', 'candidate']);
  });

  it('rejects invalid publishes before allocating the reusable six-runner build', () => {
    const workflow = readFileSync(path.join(root, '.github', 'workflows', 'publish.yml'), 'utf8');
    const preflight = workflow.indexOf('  preflight:');
    const candidate = workflow.indexOf('  candidate:');
    const publish = workflow.indexOf('  publish:');
    expect(preflight).toBeGreaterThan(-1);
    expect(candidate).toBeGreaterThan(preflight);
    expect(publish).toBeGreaterThan(candidate);
    expect(workflow.slice(preflight, candidate)).toContain('node scripts/check-release-absent.mjs');
    expect(workflow.slice(preflight, candidate)).toContain('npm run verify:tunnel-current');
    expect(workflow.slice(preflight, candidate)).toContain('Verify release metadata agrees');
    expect(workflow.slice(preflight, candidate)).toContain("APP_VERSION = '([^']+)'");
    expect(workflow.slice(preflight, candidate)).toContain('must disclose unsigned and unnotarized macOS artifacts');
    expect(workflow.slice(candidate, publish)).toContain('needs: preflight');
    expect(workflow.slice(publish)).toContain('node scripts/check-release-absent.mjs');
    expect(workflow.slice(publish).match(/npm run verify:tunnel-current/g)).toHaveLength(1);
    expect(workflow).toContain('name: paradigmeve-candidate-${{ inputs.candidate_run || github.run_id }}');
  });

  it('keeps the current changelog and reviewed release notes aligned with every published artifact', () => {
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string };
    const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
    const manifest = JSON.parse(readFileSync(path.join(root, 'extension', 'manifest.json'), 'utf8'));
    const versionSource = readFileSync(path.join(root, 'src', 'main', 'version.ts'), 'utf8');
    const tag = `v${pkg.version}`;
    const changelog = readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
    const notes = readFileSync(path.join(root, 'docs', 'release-notes', `${tag}.md`), 'utf8');
    const publish = readFileSync(path.join(root, '.github', 'workflows', 'publish.yml'), 'utf8');
    const release = readFileSync(path.join(root, '.github', 'workflows', 'release.yml'), 'utf8');

    expect(lock.version).toBe(pkg.version);
    expect(lock.packages?.['']?.version).toBe(pkg.version);
    expect(manifest.version).toBe(pkg.version);
    expect(versionSource.match(/APP_VERSION = '([^']+)'/)?.[1]).toBe(pkg.version);
    expect(changelog.match(/^## \[(\d+\.\d+\.\d+)\]/m)?.[1]).toBe(pkg.version);
    expect(notes).toContain(`## ${pkg.version}`);
    expect(notes).toMatch(/unsigned/i);
    expect(notes).toMatch(/unnotarized/i);

    const artifacts = [
      'ParadigmEve-Windows-x64-debug.exe',
      'ParadigmEve-Windows-arm64-debug.exe',
      'ParadigmEve-macOS-x64-debug.dmg',
      'ParadigmEve-macOS-arm64-debug.dmg',
      'ParadigmEve-Linux-x64-debug.AppImage',
      'ParadigmEve-Linux-x64-debug.deb',
      'ParadigmEve-Linux-arm64-debug.AppImage',
      'ParadigmEve-Linux-arm64-debug.deb',
      'ParadigmEve-Extension.zip',
      'ParadigmEve-Native-Sources.tar.gz',
      'SHA256SUMS.txt'
    ];
    expect([...packageAssets(PLATFORMS), 'ParadigmEve-Extension.zip', 'ParadigmEve-Native-Sources.tar.gz', 'SHA256SUMS.txt']).toEqual(artifacts);
    for (const artifact of artifacts) expect(notes).toContain(`\`${artifact}\``);
    const ciOnly = ['ParadigmEve-macOS-x64-debug.zip', 'ParadigmEve-macOS-arm64-debug.zip'];
    expect(candidateFiles(PLATFORMS).filter((name: string) => !artifacts.includes(name))).toEqual(ciOnly);
    for (const name of ciOnly) expect(notes).not.toContain(`\`${name}\``);
    expect(release).toContain('node scripts/release-platforms.mjs candidate-files > candidate-files.txt');
    // The candidate's checksums still cover the ZIPs, but after the full re-verify the public
    // SHA256SUMS.txt drops them so it lists only attached release assets.
    const candidateSums = candidateFiles(PLATFORMS).map((name: string) => `${'a'.repeat(64)}  ${name}\n`).join('');
    const listed = publicChecksums(PLATFORMS, candidateSums).split('\n').filter(Boolean).map((line: string) => line.slice(66));
    expect([...listed, 'SHA256SUMS.txt']).toEqual(artifacts);
    const reverify = publish.indexOf('      - name: Re-verify the checksums');
    const publicStart = publish.indexOf('      - name: Keep CI-only archives out of the public checksums');
    expect(reverify).toBeGreaterThan(0);
    expect(publicStart).toBeGreaterThan(reverify);
    const publishStep = publish.slice(publish.indexOf('      - name: Publish the release'));
    expect(publishStep).toContain('node scripts/release-platforms.mjs release-assets > release-assets.txt');
    // Every published release starts as a pre-release; only a manual promotion makes it Latest.
    expect(publishStep).toMatch(/--notes-file release-notes\.md \\\n\s+--prerelease\n/);
  });

  it('releases every platform unless one is switched off, and adds the missing files later', () => {
    const publish = yamlFile('.github/workflows/publish.yml');
    const release = yamlFile('.github/workflows/release.yml');
    for (const inputs of [publish.on.workflow_dispatch.inputs, release.on.workflow_dispatch.inputs, release.on.workflow_call.inputs]) {
      for (const platform of PLATFORMS) expect(inputs[platform]).toMatchObject({ type: 'boolean', default: true });
    }
    expect(publish.on.workflow_dispatch.inputs.add_to_release.default).toBe(false);
    expect(publish.jobs.candidate.with).toEqual({ windows: '${{ inputs.windows }}', macos: '${{ inputs.macos }}', linux: '${{ inputs.linux }}' });

    expect(selectedPlatforms({ RELEASE_WINDOWS: 'true', RELEASE_MACOS: '', RELEASE_LINUX: 'true' })).toEqual(PLATFORMS);
    const withoutMac = selectedPlatforms({ RELEASE_MACOS: 'false' });
    expect(withoutMac).toEqual(['windows', 'linux']);
    expect(() => selectedPlatforms({ RELEASE_WINDOWS: 'false', RELEASE_MACOS: 'false', RELEASE_LINUX: 'false' })).toThrow(/at least one/);
    expect(() => selectedPlatforms({ RELEASE_MACOS: 'no' })).toThrow(/true or false/);
    expect(packageMatrix(withoutMac).include.map((entry: any) => entry.platform)).toEqual(['win32', 'win32', 'linux', 'linux']);

    const sums = (platforms: ReleasePlatform[], digit: string) => candidateFiles(platforms).map((name: string) => `${digit.repeat(64)}  ${name}\n`).join('');
    const names = (text: string) => text.split('\n').filter(Boolean).map((line) => line.slice(66));
    const first = publicChecksums(withoutMac, sums(withoutMac, 'a'));
    expect(first).not.toContain('macOS');
    const notes = '# Notes\n\n## 2.5.3\n';
    expect(releaseNotes(notes, names(first))).toMatch(/^> \*\*Not in this release yet: macOS\.\*\*[^]*## 2\.5\.3\n$/);

    const both = publicChecksums(['macos'], sums(['macos'], 'b'), first);
    expect(names(both)).toEqual([...packageAssets(PLATFORMS), 'ParadigmEve-Extension.zip', 'ParadigmEve-Native-Sources.tar.gz']);
    expect(both).toContain(`${'b'.repeat(64)}  ParadigmEve-macOS-x64-debug.dmg`);
    expect(both).toContain(`${'a'.repeat(64)}  ParadigmEve-Extension.zip`);
    expect(releaseNotes(notes, names(both))).toBe(notes);
    expect(() => publicChecksums(['macos'], sums(['macos'], 'c'), both)).toThrow(/refusing to replace/);
    expect(() => assertCanAdd(['linux'], names(first))).toThrow(/refusing to replace/);
  });

  it('publishes the files of a tested candidate only when it was built from the tagged commit', () => {
    const publish = yamlFile('.github/workflows/publish.yml');
    expect(publish.on.workflow_dispatch.inputs.candidate_run).toMatchObject({ type: 'string', default: '' });
    expect(publish.jobs.candidate.if).toBe("${{ inputs.candidate_run == '' }}");
    expect(publish.jobs.publish.if).toContain("needs.preflight.result == 'success'");
    for (const job of [publish.jobs.preflight, publish.jobs.publish]) {
      const step = job.steps.find((entry: any) => entry.name === 'Require a finished candidate of this exact commit');
      expect(step.if).toBe("${{ inputs.candidate_run != '' }}");
      expect(step.run).toContain('check-run candidate-run.json "$(git rev-parse HEAD)"');
      expect(step.run).not.toContain('${{');
    }
    const steps = publish.jobs.publish.steps.map((entry: any) => entry.name);
    expect(steps.indexOf('Download the candidate')).toBeGreaterThan(steps.indexOf('Require a finished candidate of this exact commit'));
    expect(steps.indexOf('Re-verify the checksums')).toBeGreaterThan(steps.indexOf('Download the candidate'));

    const commit = 'a'.repeat(40);
    const repository = { full_name: 'owner/eve' };
    const run = { id: 1, path: '.github/workflows/release.yml', status: 'completed', conclusion: 'success', head_sha: commit, repository, head_repository: repository };
    const check = (change: object) => () => assertCandidateRun({ ...run, ...change }, commit, 'owner/eve');
    expect(check({})).not.toThrow();
    expect(check({ head_sha: 'b'.repeat(40) })).toThrow(/not the tagged commit/);
    expect(check({ conclusion: 'failure' })).toThrow(/did not succeed/);
    expect(check({ status: 'in_progress', conclusion: null })).toThrow(/did not succeed/);
    expect(check({ path: '.github/workflows/ci.yml' })).toThrow(/not a Release candidate/);
    expect(check({ head_repository: { full_name: 'other/eve' } })).toThrow(/does not belong/);
  });
});
