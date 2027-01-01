"""RobotWorks CAD Review: exact native STEP input; WebGL meshes are only display tessellations."""
from pathlib import Path
import argparse,json,hashlib,re,sys,os
import numpy as np
from geom import *
from OCP.BRepMesh import BRepMesh_IncrementalMesh
from OCP.BRep import BRep_Tool
from OCP.TopAbs import TopAbs_REVERSED
NAME=re.compile(r'^[A-Za-z0-9_+\-.]{1,160}$')
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def jsonread(p):return json.loads(p.read_text(encoding='utf-8-sig'))
def jsonwrite(p,v):p.write_text(json.dumps(v,indent=2),encoding='utf-8')
def readparts(directory):
 directory=Path(directory).resolve();m=jsonread(directory/'manifest.json')
 if not m or len(m)>500:raise ValueError('manifest must name between 1 and 500 components')
 partroot=(directory/'parts').resolve();data={}
 for name,v in m.items():
  if not NAME.fullmatch(name) or '..' in name:raise ValueError('unsafe component ID '+name)
  p=partroot/(name+'.step')
  if not p.is_file() or p.is_symlink() or p.resolve().parent!=partroot:raise ValueError('missing or invalid native part:'+name)
  s=readstep(p);ss=sol(s)
  if not ss or not all(BRepCheck_Analyzer(x).IsValid() for x in ss):raise ValueError('invalid STEP B-rep: '+name)
  v=dict(v);v['native_solids']=len(ss);v['bbox']=shape_box(s).tolist();v['volume_mm3']=massprops(s)[0];v['sha256']=digest(p)
  v['color']=v.get('color','graphite') if v.get('color','graphite') in PAL else 'graphite';v['role']=str(v.get('role','custom'));v['printed']=bool(v.get('printed',False));v['stock']=bool(v.get('stock',False));v['provisional']=bool(v.get('provisional',True))
  data[name]={**v,'shape':s}
 return directory,data
def mesh(s):
 job=BRepMesh_IncrementalMesh(s,.26,False,.29,False);job.Perform();chunks=[]
 for q in collection(s,TopAbs_FACE):
  f=TopoDS.Face_s(q);loc=TopLoc_Location();tri=BRep_Tool.Triangulation_s(f,loc)
  if tri is None:continue
  tf=loc.Transformation();pts=np.asarray([tri.Node(i).Transformed(tf).Coord() for i in range(1,tri.NbNodes()+1)],dtype='float32')
  ix=np.asarray([tri.Triangle(i).Get() for i in range(1,tri.NbTriangles()+1)])-1
  if f.Orientation()==TopAbs_REVERSED:ix=ix[:,[0,2,1]]
  a=pts[ix];n=np.cross(a[:,1]-a[:,0],a[:,2]-a[:,0]);d=np.linalg.norm(n,axis=1);ok=d>1e-10
  if ok.any():
   a=a[ok];n=n[ok]/d[ok,None];chunks.append(np.column_stack((a.reshape(-1,3),np.repeat(n,3,axis=0))).astype('<f4'))
 if not chunks:raise ValueError('no tessellation')
 return np.concatenate(chunks)
def export(directory,parent=None,rebuild=False):
 path,data=readparts(directory);meta=[];off=0
 from measurement_geometry import hole_rims
 old=jsonread(Path(parent)/'mesh.json') if parent else None
 om={x['id']:x for x in old['components']} if old else {}
 oldbin=(Path(parent)/'mesh.bin').read_bytes() if parent else b''
 if old and len(oldbin)!=int(old['vertices'])*24:raise ValueError('Parent display mesh size mismatch')
 with open(path/'mesh.tmp','wb') as f:
  for name,v in data.items():
   prior=om.get(name)
   if prior and prior['sha256']==v['sha256']:
    start=prior['offset']*24;size=prior['count']*24;chunk=oldbin[start:start+size]
    if len(chunk)!=size:raise ValueError('Invalid parent display mesh bounds')
    f.write(chunk);count=prior['count'];rims=prior.get('holeRims') if 'holeRims' in prior else hole_rims(v['shape'])
   else:
    t=mesh(v['shape']);t.tofile(f);count=len(t);rims=hole_rims(v['shape'])
   meta.append({k:v[k] for k in ('native_solids','bbox','volume_mm3','sha256','role','printed','stock','provisional')}|{'id':name,'label':v.get('label',name.replace('_',' ')),'color':PAL[v['color']],'offset':off,'count':count,'holeRims':rims,'origin':v.get('origin',name)})
   off+=count
 os.replace(path/'mesh.tmp',path/'mesh.bin')
 jsonwrite(path/'mesh.json',{'version':1,'units':'mm','strideFloat32':6,'vertices':off,'components':meta,'bounds':[np.min([v['bbox'][0] for v in data.values()],axis=0).tolist(),np.max([v['bbox'][1] for v in data.values()],axis=0).tolist()]})
 changed=sorted(k for k,v in data.items() if k not in om or v['sha256']!=om[k]['sha256']);removed=sorted(set(om)-set(data))
 result={'nativeValid':True,'components':len(data),'solids':sum(v['native_solids'] for v in data.values()),'changed':changed,'removed':removed,'displayTriangles':off//3,'scope':'CAD geometric review only; not physical hardware, motion, load, print or release verification.'}
 if parent:
  if not changed and not removed:raise ValueError('No native geometry file changed; revision not accepted.')
  result['changedPairs']=audit_pairs(data,lambda a,b:a in changed or b in changed)
  if result['changedPairs']['unresolved']:raise ValueError('Changed-pair Boolean calculation unresolved; no revision committed.')
 if rebuild:
  geom_export(path/'assembly.tmp.step',data);ss=sol(readstep(path/'assembly.tmp.step'))
  if len(ss)!=result['solids'] or not all(BRepCheck_Analyzer(s).IsValid() for s in ss):raise ValueError('reopened assembly solid count/validity mismatch')
  os.replace(path/'assembly.tmp.step',path/'assembly.step');result['assemblyReopened']=True
 else:
  ss=sol(readstep(path/'assembly.step'));result['assemblyReopened']=len(ss)==result['solids'] and all(BRepCheck_Analyzer(s).IsValid() for s in ss)
  if not result['assemblyReopened']:raise ValueError('seed assembly reopen mismatch')
 jsonwrite(path/'validation.json',result);print('VALIDATED',len(data),result['solids'],off//3,changed if parent else [],flush=True)
def demo(path,name):
 path,data=readparts(path)
 if name!='P01_demo_plate' or name not in data:raise ValueError('Demo applies only to the synthetic DemoFixture plate.')
 s=data[name]['shape'];cutter=cyl([30,20,-1],[0,0,1],3,10)
 out=subtract(s,cutter);v0=massprops(s)[0];v1=massprops(out)[0]
 if v0-v1<1 or not all(BRepCheck_Analyzer(x).IsValid() for x in sol(out)) or len(sol(out))!=len(sol(s)):raise ValueError('demo cut invalid or ineffective')
 w=STEPControl_Writer();w.Transfer(out,STEPControl_AsIs);tmp=path/'parts'/(name+'.tmp.step');assert w.Write(str(tmp))==IFSelect_RetDone
 os.replace(tmp,path/'parts'/(name+'.step'));jsonwrite(path/'edit-report.json',{'method':'DETERMINISTIC DEMO, not natural-language interpretation','component':name,'operation':'6 mm cylindrical plate opening centred at (30,20) mm','removed_mm3':v0-v1});print('DEMO',name,v0-v1)
def audit_readonly(directory,specs=None):
 path,data=readparts(directory)
 m=jsonread(path/'mesh.json')
 expected={x['id']:x['sha256'] for x in m['components']}
 hashes=expected=={k:v['sha256'] for k,v in data.items()}
 ss=sol(readstep(path/'assembly.step'));count=sum(v['native_solids'] for v in data.values())
 reopened=len(ss)==count and all(BRepCheck_Analyzer(s).IsValid() for s in ss)
 result=audit_pairs(data)
 from mechanical_checks import evaluate
 engineering=evaluate(path,data,specs)
 checks=[c['status'] for c in engineering]
 verdict='FAIL' if not reopened or not hashes or result['overlap_count'] or 'FAIL' in checks else ('UNKNOWN' if result['unresolved'] or 'UNKNOWN' in checks else 'PASS')
 mechanical_verdict={'status':verdict,'scope':'Native neutral intersections, explicitly sampled joint motion, configured torque and sampled assembly. Not continuous or physical release certification.'}
 print(json.dumps({'nativeValid':True,'solids':count,'assemblyReopened':reopened,'hashesMatched':hashes,'overlapCount':result['overlap_count'],'tested':result['tested'],'unresolvedCount':len(result['unresolved']),'topOverlaps':result['overlap'][:6],'mechanical':engineering,'mechanicalVerdict':mechanical_verdict}),flush=True)
if __name__=='__main__':
 p=argparse.ArgumentParser();p.add_argument('action',choices=['export','demo','audit']);p.add_argument('folder');p.add_argument('--parent');p.add_argument('--component');p.add_argument('--rebuild',action='store_true');p.add_argument('--specs-json');a=p.parse_args()
 if a.action=='export':export(a.folder,a.parent,a.rebuild)
 elif a.action=='audit':audit_readonly(a.folder,json.loads(a.specs_json) if a.specs_json else None)
 else:demo(a.folder,a.component)

