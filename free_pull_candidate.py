
from pathlib import Path
import argparse,json,math,shutil,hashlib
from geom import *
from cad_tools import readparts
from OCP.gp import gp_GTrsf,gp_Mat,gp_XYZ
from OCP.BRepBuilderAPI import BRepBuilderAPI_GTransform,BRepBuilderAPI_MakeVertex
from OCP.BRepExtrema import BRepExtrema_DistShapeShape
from OCP.ShapeFix import ShapeFix_Shape

def volume(s):return float(sum(abs(massprops(x)[0]) for x in sol(s)))
def basis(n):
 n=av(n);n/=np.linalg.norm(n);u=np.cross(n,[0,0,1] if abs(n[2])<.9 else [1,0,0]);u/=np.linalg.norm(u);v=np.cross(n,u);return np.column_stack((u,v,n))
def frame_bounds(s,R):
 return shape_box(moved(s,R.T,np.zeros(3)))
def slab(s,R,box,t0,t1):
 if t1-t0<1e-7:return None
 lo,hi=box;cutbox=Box(P([lo[0]-2,lo[1]-2,t0]),P([hi[0]+2,hi[1]+2,t1])).Shape()
 q=bmake(Common,s,moved(cutbox,R,np.zeros(3)))
 return q if sol(q) else None
def affine(s,A,off):
 g=gp_GTrsf();g.SetVectorialPart(gp_Mat(*map(float,A.reshape(-1))));g.SetTranslationPart(gp_XYZ(*map(float,off)))
 op=BRepBuilderAPI_GTransform(s,g,True)
 if not op.IsDone():raise ValueError('Native affine transformation failed')
 return op.Shape()
def find_surface(s,p):
 d=BRepExtrema_DistShapeShape(BRepBuilderAPI_MakeVertex(P(p)).Vertex(),s)
 if not d.IsDone() or d.NbSolution()<1:raise ValueError('Unable to confirm grabbed surface')
 if d.Value()>1.25:raise ValueError(f'Grab is no longer on the selected CAD surface ({d.Value():.2f} mm discrepancy); apply earlier pulls first')
 return av(d.PointOnShape2(1).Coord())
def deform(s,op):
 axis=av(op['axis']);d=av(op['delta']);grab=av(op['grab']);influence=float(op['influence'])
 if any(x.shape!=(3,) or not np.isfinite(x).all() for x in [axis,d,grab]) or np.linalg.norm(axis)<1e-8 or not .05<=influence<=1.0 or np.linalg.norm(d)<.05 or np.linalg.norm(d)>1000:raise ValueError('Invalid free-pull parameters')
 n=axis/np.linalg.norm(axis);R=basis(n);box=frame_bounds(s,R);lo,hi=box[:,2];span=hi-lo
 if span<.3:raise ValueError('Selected pull direction has insufficient thickness')
 p=find_surface(s,grab)
 b=float(np.clip(np.dot(n,p),lo+.0001,hi-.0001))
 width=max(.15,influence*span)
 # The stationary region remains exact. The grabbed plane moves by d; on a real outer edge
 # the outer tip follows rigidly. Interior grabs fade on both sides.
 a=max(lo-.01,b-width)
 end=(hi-b)<=max(.35,.07*span)
 c=hi+.01 if end else min(hi+.01,b+width)
 # Avoid near-inverted slabs and invalid folds in the deformed solid.
 segments=[];expected=0.;rows=[]
 def add(seg,A=None,off=None,tag='fixed'):
  nonlocal expected
  if seg is None:return
  if A is None:q=seg;det=1.
  else:
   det=float(np.linalg.det(A))
   if det<=.08:raise ValueError('Pull would collapse or invert a solid section. Change the direction or influence.')
   q=affine(seg,A,off)
  expected+=volume(seg)*det;segments.append(q);rows.append({'region':tag,'determinant':det})
 add(slab(s,R,box,lo-.01,a),tag='fixed below')
 A=np.eye(3)+np.outer(d,n)/(b-a);off=-d*a/(b-a)
 add(slab(s,R,box,a,b),A,off,'stretch or shear')
 if end:
  upper=slab(s,R,box,b,hi+.01)
  if upper is not None:
   segments.append(moved(upper,np.eye(3),d));expected+=volume(upper);rows.append({'region':'moving tip','determinant':1.})
 else:
  A=np.eye(3)-np.outer(d,n)/(c-b);off=d*c/(c-b)
  add(slab(s,R,box,b,c),A,off,'blend back')
  add(slab(s,R,box,c,hi+.01),tag='fixed above')
 if not segments:raise ValueError('No material to pull')
 q=fuse(segments)
 # Reconcile coincident transformed boundaries using the native topology fixer only if required.
 if len(sol(q))!=1 or not BRepCheck_Analyzer(q).IsValid():
  fixer=ShapeFix_Shape(q);fixer.Perform();q=fixer.Shape()
 q=checked(q,'free pull selected B-rep',True)
 error=abs(volume(q)-expected)
 if error>max(.04,expected*.001):raise ValueError(f'Deformed section volume mismatch ({error:.5f} mm3); not committed')
 return q,{'nativeGrab':p.tolist(),'axis':n.tolist(),'delta':d.tolist(),'influence':influence,'projectionIntervalMm':[lo,hi],'bandMm':[a,b,c],'endPull':bool(end),'volumeExpectedMm3':expected,'volumeErrorMm3':error,'segments':rows}
def save(source,stage,component,ops):
 source=Path(source).resolve();stage=Path(stage).resolve()
 if source==stage or stage.exists():raise ValueError('Destination must be new')
 _,data=readparts(source);m=json.loads((source/'manifest.json').read_text(encoding='utf-8-sig'))
 if component not in data or not data[component]['printed'] or len(sol(data[component]['shape']))!=1:raise ValueError('Select a single printable native component')
 if not isinstance(ops,list) or not 1<=len(ops)<=12:raise ValueError('Apply 1–12 free pulls at a time')
 original=data[component]['shape'];shape=original;reports=[]
 for op in ops:shape,rep=deform(shape,op);reports.append(rep)
 replacement={**data,component:{**data[component],'shape':shape}}
 au=audit_pairs(replacement,lambda a,b:component in (a,b))
 if au['unresolved']:raise ValueError('Intersection calculation unresolved; no edit published')
 (stage/'parts').mkdir(parents=True)
 for name in m:
  p=stage/'parts'/(name+'.step')
  if name!=component:shutil.copy2(source/'parts'/(name+'.step'),p)
  else:
   w=STEPControl_Writer();assert w.Transfer(shape,STEPControl_AsIs)==IFSelect_RetDone;assert w.Write(str(p))==IFSelect_RetDone
   reopened=checked(readstep(p),'STEP readback',True)
   if abs(volume(reopened)-volume(shape))>max(.02,volume(shape)*.0002):raise ValueError('STEP reopen volume mismatch')
 hashes={n:hashlib.sha256((stage/'parts'/(n+'.step')).read_bytes()).hexdigest() for n in m}
 if any(hashes[n]!=data[n]['sha256'] for n in m if n!=component) or hashes[component]==data[component]['sha256']:raise ValueError('Selected-only free edit invariant failed')
 (stage/'manifest.json').write_text(json.dumps(m,indent=2))
 recipe=source/'shape_recipe.json'
 if recipe.exists():
  q=json.loads(recipe.read_text())
  if q['hashes']=={n:v['sha256'] for n,v in data.items()}:
   q['hashes']=hashes;q['incomplete']=True;q['freeEdited']=sorted(set(q.get('freeEdited',[])+[component]))
   q['edits']=[e for e in q['edits'] if component not in e['components']]
   (stage/'shape_recipe.json').write_text(json.dumps(q,indent=2))
 report={'selected':component,'unchangedPartBytes':len(m)-1,'operations':reports,'beforeVolumeMm3':volume(original),'afterVolumeMm3':volume(shape),'changedPairs':au['tested'],'overlapCount':au['overlap_count'],'overlapWitnesses':au['overlap'][:20],'scope':'Native continuous piecewise-affine free deformation; joint fit and torque model invalidated pending redesign. Clashes are reported, not blocked.'}
 (stage/'free_pull_report.json').write_text(json.dumps(report,indent=2));print('FREE_PULL',json.dumps(report),flush=True)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('--source');p.add_argument('--stage');p.add_argument('--component');p.add_argument('--ops');a=p.parse_args();save(a.source,a.stage,a.component,json.loads(a.ops))

