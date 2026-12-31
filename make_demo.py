"""Generate an original, synthetic fixture entirely on the local machine."""
from pathlib import Path
import tempfile
from geom import Box, P, cyl, STEPControl_Writer, STEPControl_AsIs, IFSelect_RetDone
from cad_tools import jsonwrite
from import_model import import_model, ROOT

def build():
    if (ROOT / 'seeds' / 'DemoFixture').exists():
        print('Synthetic DemoFixture already exists; original preserved.')
        return
    with tempfile.TemporaryDirectory(prefix='synthetic-fixture-', dir=ROOT) as tmp:
        work = Path(tmp)
        (work/'parts').mkdir()
        # These are simple geometric primitives, not reverse-engineered hardware or vendor geometry.
        shapes = {
            'P01_demo_plate': (Box(P([0,0,0]),60,40,8).Shape(), 'fixed', 'graphite', True, False),
            'P02_demo_block': (Box(P([8,8,8]),12,24,16).Shape(), 'fixed', 'white', True, False),
            'H01_demo_pin': (cyl([48,10,8],[0,0,1],3,12), 'fixed', 'steel', False, False),
            'H02_demo_spacer': (cyl([48,30,8],[0,0,1],5,2), 'fixed', 'brass', False, False),
        }
        manifest = {}
        for name, (shape, role, color, printed, stock) in shapes.items():
            writer = STEPControl_Writer()
            writer.Transfer(shape, STEPControl_AsIs)
            if writer.Write(str(work/'parts'/(name+'.step'))) != IFSelect_RetDone:
                raise RuntimeError('Synthetic STEP generation failed')
            manifest[name] = dict(role=role,color=color,printed=printed,stock=stock,provisional=True)
        jsonwrite(work/'manifest.json',manifest)
        import_model('DemoFixture',work,allow_demo=True)

if __name__ == '__main__': build()

