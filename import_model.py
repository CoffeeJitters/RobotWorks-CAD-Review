"""Import a user-owned local collection of STEP components; no external requests."""
from pathlib import Path
import argparse, json, re, shutil, tempfile, os
from cad_tools import export, jsonread, jsonwrite, NAME

ROOT = Path(__file__).resolve().parent
ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$')

def import_model(model_id, source, *, allow_demo=False):
    if not ID.fullmatch(model_id) or (model_id == 'DemoFixture' and not allow_demo):
        raise ValueError('Use a unique model ID containing letters, digits, underscores or hyphens; DemoFixture is reserved.')
    src = Path(source).resolve()
    manifest = jsonread(src / 'manifest.json')
    if not isinstance(manifest, dict) or not 1 <= len(manifest) <= 500:
        raise ValueError('Manifest must name 1-500 objects.')
    seeds = ROOT / 'seeds'
    seeds.mkdir(exist_ok=True)
    target = seeds / model_id
    if target.exists():
        raise FileExistsError('Original model ID already exists. Choose a new ID; never overwrite a seed.')
    # Build new import in an isolated temporary folder outside seed discovery.
    with tempfile.TemporaryDirectory(prefix='local-import-', dir=ROOT) as tmp:
        work = Path(tmp) / 'model'
        (work / 'parts').mkdir(parents=True)
        clean = {}
        part_root = (src / 'parts').resolve()
        for name, spec in manifest.items():
            if not NAME.fullmatch(name) or '..' in name or not isinstance(spec, dict):
                raise ValueError('Invalid component identifier/specification.')
            part = part_root / (name + '.step')
            if not part.is_file() or part.is_symlink() or part.resolve().parent != part_root:
                raise ValueError('Missing native STEP part: ' + name)
            if not isinstance(spec.get('printed'), bool):
                raise ValueError('Each component requires an explicit boolean printed flag: ' + name)
            clean[name] = {k: spec[k] for k in ('role', 'color', 'printed', 'stock', 'provisional', 'label') if k in spec}
            clean[name].setdefault('role', 'custom')
            clean[name].setdefault('color', 'graphite')
            clean[name].setdefault('stock', False)
            clean[name].setdefault('provisional', True)
            if not all(isinstance(clean[name][k], bool) for k in ('printed','stock','provisional')):
                raise ValueError('Classification flags must be booleans.')
            if not all(isinstance(clean[name][k], str) for k in ('role','color')):
                raise ValueError('Role and color must be strings.')
            shutil.copyfile(part, work / 'parts' / (name + '.step'))
        jsonwrite(work / 'manifest.json', clean)
        export(work, rebuild=True)
        profile = src / 'mechanical_profile.json'
        if profile.is_file() and not profile.is_symlink() and profile.stat().st_size <= 262144:
            q = jsonread(profile)
            hashes = {c['id']: c['sha256'] for c in jsonread(work / 'mesh.json')['components']}
            if q.get('version') != 1 or q.get('hashes') != hashes:
                raise ValueError('Mechanical profile does not match imported native hashes.')
            q.pop('motion_evidence', None); q.pop('assembly_evidence', None)
            jsonwrite(work / 'mechanical_profile.json', q)
        # Atomic rename; destination must not exist.
        os.rename(work, target)
    print('Imported', model_id, 'as immutable native components. Restart the local server to discover it.')

if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('model_id')
    cli.add_argument('source', help='Directory containing manifest.json and parts/ID.step')
    a = cli.parse_args()
    import_model(a.model_id, a.source)

