"""Build the static public model demo into a new or empty directory."""
import argparse
from pathlib import Path
import shutil

from web_assets import MODEL_ASSETS


def export_public(source, destination):
    destination.mkdir(parents=True, exist_ok=True)
    if any(destination.iterdir()):
        raise ValueError('Public release directory must be empty')
    page = (source / 'index.html').read_text(encoding='utf-8')
    for original, public in (
        ('data-edition="workspace"', 'data-edition="public"'),
        ('<title>HelioHelix · 镜道几何试验台</title>', '<title>HelioHelix · 系统建模与镜道推演</title>'),
        ('<h1>镜道几何试验台</h1>', '<h1>清洗车辆系统建模</h1>'),
    ):
        if page.count(original) != 1:
            raise ValueError('Missing or ambiguous page element: ' + original)
        page = page.replace(original, public)
    fleet_link = '<a id="fleetEntry" href="./fleet.html">车队联合推演</a>'
    if page.count(fleet_link) != 1:
        raise ValueError('Missing or ambiguous workspace fleet link')
    page = page.replace(fleet_link, '')
    for name in MODEL_ASSETS:
        target = destination / name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source / name, target)
    (destination / 'index.html').write_text(page, encoding='utf-8')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    args = parser.parse_args()
    export_public(Path(__file__).resolve().parents[1], args.destination)
