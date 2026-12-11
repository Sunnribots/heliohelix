"""Install an ECS-tested release at /heliohelix/ without restarting MFOSOSS."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path('/opt/heliohelix')
NGINX = Path('/etc/nginx/conf.d/mfososs.conf')
INC = Path('/etc/nginx/heliohelix.inc')
FILES = ['index.html', 'signin.html', 'studio.css', 'app.mjs', 'scene.mjs', 'view.mjs',
         'engine.mjs', 'arm-geometry.mjs', 'truck.mjs', 'docking.mjs', 'dock-view.mjs',
         'occupancy.mjs', 'vendor/octomap.wasm', 'vendor/three.module.min.js',
         'vendor/helio-cjk.woff2', 'vendor/FONT-LICENSE.txt', 'vendor/THREE-LICENSE.txt', 'vendor/OCTOMAP-LICENSE.txt']


def replace(path, contents):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as out:
        out.write(contents)
        name = out.name
    try:
        os.chmod(name, 0o644)
        os.replace(name, path)
    finally:
        Path(name).unlink(missing_ok=True)


def point(path, target):
    temp = path.parent / ('.link-' + str(os.getpid()))
    try:
        temp.symlink_to(target)
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def publish(source, private, revision):
    if not re.fullmatch(r'[0-9a-f]{12,40}', revision):
        raise ValueError('Invalid Git revision')
    doc = json.loads(private.read_text())
    if doc.get('project', {}).get('id') != 'project-01' or doc.get('site_id') != 'project-01-site-3':
        raise ValueError('Dataset outside configured project access gate')
    includes = NGINX.read_bytes()
    inserted = b' include /etc/nginx/heliohelix.inc;\n'
    marker = b' server_name 8.141.17.78;\n'
    if includes.count(marker) != 1 or includes.count(inserted) > 1:
        raise ValueError('Unexpected production IP server configuration')
    old_inc = INC.read_bytes() if INC.exists() else None
    new_inc = (source/'deploy/heliohelix.inc').read_text().replace('@REVISION@', revision).encode()
    releases = ROOT/'releases'
    releases.mkdir(exist_ok=True, parents=True)
    release = releases/revision
    current = ROOT/'current'
    previous = os.readlink(current) if current.is_symlink() else None
    if release.exists():
        raise FileExistsError('Release already exists: '+str(release))
    created = False
    try:
        with tempfile.TemporaryDirectory(dir=ROOT, prefix='.stage-') as stage:
            pkg = Path(stage)/'release'
            for name in FILES:
                target = pkg/'web'/name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source/name, target)
                target.chmod(0o644)
            (pkg/'private').mkdir()
            shutil.copyfile(private, pkg/'private/delingha.json')
            (pkg/'REVISION').write_text(revision+'\n')
            os.rename(pkg, release)
            created = True
        if old_inc != new_inc:
            replace(INC, new_inc)
        if inserted not in includes:
            replace(NGINX, includes.replace(marker, marker+inserted))
        point(current, release)
        subprocess.run(['nginx','-t'],check=True)
        subprocess.run(['systemctl','reload','nginx'],check=True)
    except BaseException:
        if previous:
            point(current, previous)
        elif current.is_symlink():
            current.unlink()
        replace(NGINX, includes)
        if old_inc is None:
            INC.unlink(missing_ok=True)
        else:
            replace(INC, old_inc)
        subprocess.run(['nginx','-t'],check=True)
        subprocess.run(['systemctl','reload','nginx'],check=True)
        if created:
            shutil.rmtree(release)
        raise
    print('Active:', revision, 'Previous:', previous)

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('source', type=Path)
    parser.add_argument('private_dataset', type=Path)
    parser.add_argument('revision')
    args = parser.parse_args()
    ROOT.mkdir(exist_ok=True)
    with (ROOT/'deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        publish(args.source, args.private_dataset, args.revision)
