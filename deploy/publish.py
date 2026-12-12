"""Install an ECS-tested release at /heliohelix/ without restarting MFOSOSS."""
import argparse
import fcntl
import json
import http.client
import socket
import time
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from web_assets import MODEL_ASSETS

ROOT = Path('/opt/heliohelix')
NGINX = Path('/etc/nginx/conf.d/mfososs.conf')
INC = Path('/etc/nginx/heliohelix.inc')
FILES = ('index.html', 'signin.html', 'fleet.html', 'fleet.css', 'fleet-ui.mjs', *MODEL_ASSETS)
UNIT = Path('/etc/systemd/system/heliohelix-fleet.service')
BACKEND = ('fleet.mjs', 'fleet-depot.mjs', 'fleet-server.mjs', 'fleet-network.mjs')
PRIVATE_SITES = {
    'delingha.json': 'project-01-site-3',
    'delingha-aisle.json': 'project-01-site-3',
    'delingha-50mw.json': 'project-01-site-1',
    'delingha-multi.json': 'project-01-site-1',
}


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


def validate_dataset(name, doc):
    # The destination determines the access gate. Never trust a supplied filename
    # or the top-level site alone when packaging project-wide DT exports.
    site = PRIVATE_SITES[name]
    if doc.get('project', {}).get('id') != 'project-01' or doc.get('site_id') != site:
        raise ValueError('Dataset outside configured project access gate: ' + name)
    geometry = doc.get('geometry', {})
    roads, mirrors = geometry.get('roads', []), geometry.get('mirrors', [])
    if any(row.get('site_id') != site for row in [*roads, *mirrors]):
        raise ValueError('Road or mirror outside the selected site: ' + name)
    fields = doc.get('heliohelix', {})
    context = fields.get('fieldContext', {})
    service = fields.get('service', {})
    stations = service.get('stations', [])
    tower = context.get('tower')
    # Older local-coordinate context records omit site attributes.
    for row in [*context.get('roads', []), *service.get('obstacleMirrors', []), tower or {}]:
        if row.get('site_id', site) != site or row.get('siteId', site) != site:
            raise ValueError('Field context outside the selected site: ' + name)
    road_id = fields.get('roadId')
    if any(s.get('siteId') != site or s.get('roadId') != road_id for s in stations):
        raise ValueError('Station outside the selected site or aisle: ' + name)
    if name == 'delingha.json':
        return
    multi = name == 'delingha-multi.json'
    if multi:
        sections = fields.get('workSections', [])
        lanes = {s['id'] for s in sections if s.get('kind') == 'wash'}
        sources = {r['id'] for r in context.get('roads', []) if r.get('site_id') == site}
        if (len(lanes) < 2 or not fields.get('finishAtExit')
                or not any(s.get('kind') == 'transit' for s in sections)
                or lanes != {m.get('workSection') for m in mirrors}
                or any(not s.get('sourceIds') or not set(s['sourceIds']) <= sources for s in sections)
                or sum(s.get('kind') == 'battery' for s in stations) != 1
                or sum(s.get('kind') == 'water' for s in stations) < 2
                or any(len(s.get('exit', [])) < 2 or s.get('returnStationM') != 0 for s in stations)):
            raise ValueError('Incomplete multi-aisle trial or service facilities')
    if (doc.get('scene_slice', {}).get('kind') != ('multi-aisle' if multi else 'reviewed-single-aisle')
            or not road_id or len(roads) != 1 or roads[0].get('id') != road_id or not mirrors):
        raise ValueError('Expected one reviewed aisle and its mirrors: ' + name)
    if (not fields.get('cleaningPose') or not tower
            or not any(r.get('id') == road_id for r in context.get('roads', []))):
        raise ValueError('Expected field context and cleaning pose for the reviewed aisle: ' + name)
    if name == 'delingha-aisle.json' and not {'water', 'battery'}.issubset({s.get('kind') for s in stations}):
        raise ValueError('Expected planned water and charge stops for the 10 MW aisle')


def check_scheduler():
    # Probe the restricted Unix service. Public requests still require login and field access.
    with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as sock:
        sock.settimeout(60)
        for i in range(60):
            try:
                sock.connect('/run/heliohelix-fleet/api.sock')
                break
            except (FileNotFoundError, ConnectionRefusedError):
                if i == 59:
                    raise
                time.sleep(.25)
        sock.sendall(b'POST /fleet-run HTTP/1.1\r\nHost: heliohelix\r\nContent-Type: application/json\r\n'
                     b'Content-Length: 2\r\nConnection: close\r\n\r\n{}')
        reply = http.client.HTTPResponse(sock)
        reply.begin()
        if reply.status != 200:
            raise RuntimeError('Fleet service unavailable')
        data = json.load(reply)
        result = data['summary']
        if not result['washed'] or result['duplicateCount'] or result['washed'] != data['field']['stats']['reachable']:
            raise RuntimeError('Fleet schedule failed consistency check')
        print('Fleet smoke test:', result['laneCount'], 'lanes,', result['washed'], 'mirrors')


def publish(source, private, revision, aisle=None, field50=None, multi=None, fleet=None):
    if not re.fullmatch(r'[0-9a-f]{12,40}', revision):
        raise ValueError('Invalid Git revision')
    private_files = {
        'delingha.json': private,
        'delingha-aisle.json': aisle or private.with_name('delingha-aisle.json'),
        'delingha-50mw.json': field50 or private.with_name('delingha-50mw.json'),
        'delingha-multi.json': multi or private.with_name('delingha-multi.json'),
    }
    datasets = {name: path.read_bytes() for name, path in private_files.items()}
    for name, data in datasets.items():
        validate_dataset(name, json.loads(data))
    fleet_data = (fleet or private.with_name('field.json')).read_bytes()
    snapshot = json.loads(fleet_data)
    if (snapshot.get('schema') != 'heliohelix.fleet.v1' or snapshot.get('project_id') != 'project-01'
            or snapshot.get('site_id') != 'project-01-site-1'
            or not all(snapshot.get(k) for k in ('mirrors', 'roads', 'stations', 'tower'))):
        raise ValueError('Invalid 50 MW fleet snapshot')
    unit = (source/'deploy'/UNIT.name).read_bytes()
    old_unit = UNIT.read_bytes() if UNIT.exists() else None
    service_changed = False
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
            for name, data in datasets.items():
                (pkg/'private'/name).write_bytes(data)
            field_path = pkg/'private/field.json'
            field_path.write_bytes(fleet_data)
            shutil.chown(field_path, group='nginx')
            field_path.chmod(0o640)
            (pkg/'backend').mkdir()
            for name in BACKEND:
                shutil.copyfile(source/name, pkg/'backend'/name)
                (pkg/'backend'/name).chmod(0o644)
            for name in MODEL_ASSETS:
                if name.endswith('.mjs'):
                    (pkg/'backend'/name).symlink_to('../web/'+name)
            for folder in (pkg, pkg/'web', pkg/'web/vendor', pkg/'private', pkg/'backend'):
                folder.chmod(0o755)
            (pkg/'REVISION').write_text(revision+'\n')
            os.rename(pkg, release)
            created = True
        if old_inc != new_inc:
            replace(INC, new_inc)
        if inserted not in includes:
            replace(NGINX, includes.replace(marker, marker+inserted))
        subprocess.run(['nginx','-t'],check=True)
        point(current, release)
        replace(UNIT, unit)
        service_changed = True
        subprocess.run(['systemctl','daemon-reload'],check=True)
        subprocess.run(['systemctl','enable',UNIT.name],check=True)
        subprocess.run(['systemctl','restart',UNIT.name],check=True)
        check_scheduler()
        subprocess.run(['systemctl','reload','nginx'],check=True)
    except BaseException:
        if previous:
            point(current, previous)
        elif current.is_symlink():
            current.unlink()
        if service_changed:
            if old_unit is None:
                subprocess.run(['systemctl','disable','--now',UNIT.name])
                UNIT.unlink(missing_ok=True)
            else:
                replace(UNIT, old_unit)
            subprocess.run(['systemctl','daemon-reload'])
            if old_unit is not None:
                subprocess.run(['systemctl','restart',UNIT.name])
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
    parser.add_argument('--aisle',type=Path,help='Private field aisle export; defaults to delingha-aisle.json beside the frozen segment')
    parser.add_argument('--field50',type=Path,help='Private 50 MW aisle export; defaults to delingha-50mw.json beside the frozen segment')
    parser.add_argument('--multi',type=Path,help='Private 50 MW linked wash routes and facility export')
    parser.add_argument('--fleet',type=Path,help='Private 50 MW fleet snapshot from export-fleet.cjs')
    args = parser.parse_args()
    ROOT.mkdir(exist_ok=True)
    with (ROOT/'deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        publish(args.source, args.private_dataset, args.revision, args.aisle, args.field50, args.multi, args.fleet)
