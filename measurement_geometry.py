"""Exact closed cylindrical hole rims extracted from the native STEP B-rep."""
from geom import *
from OCP.BRepAdaptor import BRepAdaptor_Curve,BRepAdaptor_Surface
from OCP.GeomAbs import GeomAbs_Circle,GeomAbs_Cylinder
from OCP.TopAbs import TopAbs_REVERSED
def hole_rims(shape):
    out={}
    for f in collection(shape,TopAbs_FACE):
        face=TopoDS.Face_s(f);surf=BRepAdaptor_Surface(face)
        if surf.GetType()!=GeomAbs_Cylinder or face.Orientation()!=TopAbs_REVERSED:continue
        for e in collection(face,TopAbs_EDGE):
            edge=BRepAdaptor_Curve(TopoDS.Edge_s(e))
            if edge.GetType()!=GeomAbs_Circle or edge.LastParameter()-edge.FirstParameter()<2*math.pi-1e-5:continue
            cir=edge.Circle();r=cir.Radius()
            if abs(r-surf.Cylinder().Radius())>1e-5 or r<.1:continue
            center=list(cir.Location().Coord());axis=list(cir.Axis().Direction().Coord())
            # Canonical unoriented axis, avoid duplicate topology.
            if next((t for t in axis if abs(t)>1e-8),1)<0:axis=[-x for x in axis]
            key=tuple(round(x,5) for x in center+axis+[r])
            out[key]={'center':[round(x,8) for x in center],'axis':[round(x,9) for x in axis],'radius':round(r,8)}
    return list(out.values())

if __name__=='__main__':
    root=Path(__file__).resolve().parent
    index={}
    for folder in list((root/'seeds').iterdir())+list((root/'revisions').iterdir()):
        if not (folder/'parts').is_dir() or not (folder/'mesh.json').exists():continue
        m=json.loads((folder/'mesh.json').read_text(encoding='utf-8-sig'))
        for c in m['components']:
            p=folder/'parts'/(c['id']+'.step')
            digest=hashlib.sha256(p.read_bytes()).hexdigest()
            if digest!=c['sha256']:raise ValueError('Stale mesh hash for '+c['id'])
            if digest in index:continue
            index[digest]=hole_rims(readstep(p))
    (root/'measurement-circle-index.json').write_text(json.dumps({k:v for k,v in index.items() if v},separators=(',',':')),encoding='utf-8')
    print('Indexed',len(index),'unique native parts,',sum(len(v) for v in index.values()),'complete internal circle rims.')
