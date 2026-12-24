"""Assembles the Echo app (Windows x64) from the eve commit pinned in src/main/echo-vision-manifest.json.

  python -I scripts/build-echo-app.py --source <echo checkout> --work <build folder>

It needs a finished `cargo build --release --locked` in <work>/target and writes <work>/echo-eve-<commit>.zip.
Set RUSTFLAGS for that build: `-C target-feature=+crt-static`, so no C++ runtime has to be installed, and
`--remap-path-prefix` for the cargo home, the source and the target folder. Programs that name the home folder are refused.
Nothing is installed: no Inno Setup, no registry, no PATH.
"""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile
import tempfile
import zipfile

REPO = Path(__file__).resolve().parent.parent
PYTHON = {
    'url': 'https://www.python.org/ftp/python/3.13.17/python-3.13.17-embed-amd64.zip',
    'sha256': '9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38',
}
BRIDGE = ('bridge.py', 'first_run.py', 'VERSION', 'freefall_service.py', 'killswitch.py', 'local_model.py',
          'local_planner_server.py', 'screen.py', 'tray.py', 'echo.ico')
RELOCATE = (
    ('BRAIN_PY = Path(r"C:\\Program Files\\Freefall\\brain\\python\\python.exe")',
     'BRAIN_PY = ROOT / "brain" / "python" / "python.exe"'),
    ('CLIENT = Path(os.environ.get("ECHO_CLIENT", r"C:\\ft\\release\\freefall-windows.exe"))',
     'CLIENT = ROOT / "bin" / "freefall-windows.exe"'),
)


def digest(path):
    with open(path, 'rb') as handle:
        return hashlib.file_digest(handle, 'sha256').hexdigest()


def run(*command, **options):
    return subprocess.run([str(part) for part in command], check=True, **options)


def write_zip(stage, target):
    files = sorted(path for path in stage.rglob('*') if path.is_file())
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for path in files:
            info = zipfile.ZipInfo(path.relative_to(stage).as_posix(), (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 0
            archive.writestr(info, path.read_bytes())
    return len(files)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--work', type=Path, required=True)
    parser.add_argument('--lock', type=Path, default=REPO / 'scripts' / 'echo-app-python.lock')
    parser.add_argument('--commit', default=None)
    options = parser.parse_args()
    source, work = options.source.resolve(), options.work.resolve()
    commit = options.commit or json.loads(
        (REPO / 'src/main/echo-vision-manifest.json').read_text('utf-8'))['driverReference']['commit']

    for name in ('echo.exe', 'freefall-windows.exe'):
        if str(Path.home()).encode().lower() in (work / 'target/release' / name).read_bytes().lower():
            sys.exit(f'{name} contains the path of the home folder; build it with --remap-path-prefix')

    archive = run('git', '-C', source, 'archive', commit, capture_output=True).stdout
    python_zip = work / 'dl' / PYTHON['url'].rsplit('/', 1)[1]
    if not python_zip.is_file():
        python_zip.parent.mkdir(parents=True, exist_ok=True)
        run('curl', '-sSf', '--retry', '3', '-o', python_zip, PYTHON['url'])
    if digest(python_zip) != PYTHON['sha256']:
        sys.exit('the python.org archive does not match its SHA-256')

    stage = work / 'stage'
    if stage.exists():
        shutil.rmtree(stage)
    with tempfile.TemporaryDirectory(dir=work) as scratch:
        tree = Path(scratch)
        with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
            tar.extractall(tree, filter='data')
        for folder in ('app', 'bin', 'bridge', 'installer', 'local-ai', 'freefall-src'):
            (stage / folder).mkdir(parents=True)
        shutil.copyfile(work / 'target/release/echo.exe', stage / 'app/Echo.exe')
        shutil.copyfile(work / 'target/release/freefall-windows.exe', stage / 'bin/freefall-windows.exe')
        for name in BRIDGE:
            shutil.copyfile(tree / 'bridge' / name, stage / 'bridge' / name)
        service = stage / 'bridge/freefall_service.py'
        text = service.read_text('utf-8')
        for old, new in RELOCATE:
            if text.count(old) != 1:
                sys.exit(f'expected exactly one: {old}')
            text = text.replace(old, new)
        service.write_text(text, 'utf-8', newline='\n')
        shutil.copytree(tree / 'src', stage / 'freefall-src/src')
        shutil.copyfile(tree / 'local-ai/stt_server.py', stage / 'local-ai/stt_server.py')
        for name in ('echo_keys.py', 'echo_setup_wizard.py', 'local_planners.json', 'qwen4-35b-a3b-nothink.jinja'):
            shutil.copyfile(tree / 'installer' / name, stage / 'installer' / name)
        models = json.loads((tree / 'installer/models.json').read_text('utf-8'))
        models['models'] = [model for model in models['models'] if not model['id'].startswith('kokoro_')]
        (stage / 'installer/models.json').write_text(json.dumps(models, indent=2) + '\n', 'utf-8', newline='\n')
        for name in ('LICENSE', 'NOTICE', 'CREDITS.md', 'EVE.md'):
            shutil.copyfile(tree / name, stage / name)
        shutil.copytree(tree / 'licenses', stage / 'licenses')
        shutil.copytree(REPO / 'docs/licenses/echo-app', stage / 'licenses/python-packages')

    brain = stage / 'brain/python'
    with zipfile.ZipFile(python_zip) as archive_file:
        archive_file.extractall(brain)
    pth = next(brain.glob('python*._pth'))
    pth.write_text('\n'.join([pth.stem + '.zip', '.', 'Lib\\site-packages', '..\\..\\bridge', 'import site', '']),
                   'ascii', newline='\n')
    environment = {name: value for name, value in os.environ.items() if not name.upper().startswith('PIP_')}
    environment['PIP_CONFIG_FILE'] = os.devnull
    run(sys.executable, '-I', '-m', 'venv', work / 'pipenv')
    run(work / 'pipenv/Scripts/python.exe', '-I', '-m', 'pip', 'install', '--disable-pip-version-check', '-q',
        '--no-deps', '--no-compile', '--require-hashes', '--only-binary', ':all:', '--index-url',
        'https://pypi.org/simple', '--python-version', '3.13', '--platform', 'win_amd64', '--implementation', 'cp',
        '--target', brain / 'Lib/site-packages', '-r', options.lock, env=environment)
    shutil.rmtree(brain / 'Lib/site-packages/bin', ignore_errors=True)
    shutil.copyfile(options.lock, stage / 'python-packages.lock')

    target = work / f'echo-eve-{commit[:12]}.zip'
    count = write_zip(stage, target)
    print(json.dumps({
        'commit': commit, 'name': target.name, 'size': target.stat().st_size, 'sha256': digest(target), 'files': count,
        'programs': {name: digest(stage / name) for name in ('app/Echo.exe', 'bin/freefall-windows.exe')},
    }, indent=2))


if __name__ == '__main__':
    main()
