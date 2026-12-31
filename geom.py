"""Generic OCCT solid geometry, STEP interchange and exact overlap helpers."""
import argparse, hashlib, itertools, json, math, os, sys, time
from collections import Counter
from pathlib import Path
import numpy as np
from OCP.gp import gp_Pnt,gp_Vec,gp_Dir,gp_Ax1,gp_Ax2,gp_Trsf,gp_Circ
from OCP.Geom import Geom_BezierCurve
from OCP.TColgp import TColgp_Array1OfPnt
from OCP.BRepBuilderAPI import BRepBuilderAPI_MakeEdge as Edge, BRepBuilderAPI_MakeWire as Wire, BRepBuilderAPI_MakeFace as Face, BRepBuilderAPI_Transform as Transform
from OCP.BRepPrimAPI import BRepPrimAPI_MakePrism as Prism,BRepPrimAPI_MakeCylinder as Cylinder,BRepPrimAPI_MakeRevol as Revolve,BRepPrimAPI_MakeBox as Box
from OCP.BRepAlgoAPI import BRepAlgoAPI_Cut as Cut,BRepAlgoAPI_Common as Common,BRepAlgoAPI_Fuse as Fuse
from OCP.TopTools import TopTools_ListOfShape
from OCP.BRepCheck import BRepCheck_Analyzer
from OCP.BRep import BRep_Builder
from OCP.BRepGProp import BRepGProp
from OCP.GProp import GProp_GProps
from OCP.Bnd import Bnd_Box
from OCP.BRepBndLib import BRepBndLib
from OCP.ShapeUpgrade import ShapeUpgrade_UnifySameDomain
from OCP.TopoDS import TopoDS, TopoDS_Compound
from OCP.TopLoc import TopLoc_Location
from OCP.TopAbs import TopAbs_SOLID,TopAbs_FACE,TopAbs_EDGE
from OCP.TopExp import TopExp_Explorer
from OCP.STEPControl import STEPControl_Reader,STEPControl_Writer,STEPControl_AsIs
from OCP.STEPCAFControl import STEPCAFControl_Writer
from OCP.XCAFDoc import XCAFDoc_DocumentTool,XCAFDoc_ColorGen
from OCP.TDocStd import TDocStd_Document
from OCP.TCollection import TCollection_ExtendedString as Ext
from OCP.TDataStd import TDataStd_Name
from OCP.Quantity import Quantity_Color,Quantity_TOC_RGB
from OCP.IFSelect import IFSelect_RetDone
from OCP.Interface import Interface_Static

av=lambda p: np.array(p,dtype=float)
P=lambda p:gp_Pnt(*map(float,p))
V=lambda p:gp_Vec(*map(float,p))
Q=lambda p:gp_Dir(*map(float,p))
PAL={'graphite':'#43464b','dark':'#292c30','steel':'#b0b6bd','motor':'#34393e','brass':'#be9254','rubber':'#1d2024','white':'#d2d5d5'}
def collection(sh,ty):
 e=TopExp_Explorer(sh,ty)
 while e.More():
  yield e.Current()
  e.Next()
def sol(sh): return list(collection(sh,TopAbs_SOLID))
def compound(shs):
 b=BRep_Builder();c=TopoDS_Compound();b.MakeCompound(c)
 for sh in shs:b.Add(c,sh)
 return c
def shape_box(sh):
 b=Bnd_Box();BRepBndLib.AddOptimal_s(sh,b,False,False);return np.asarray(b.Get()).reshape(2,3)
def overlap(a,b,tol=1e-7):return np.min(np.minimum(a[1],b[1])-np.maximum(a[0],b[0]))>tol
def massprops(sh):
 g=GProp_GProps();BRepGProp.VolumeProperties_s(sh,g,False,False,False)
 return g.Mass(),av(g.CentreOfMass().Coord())
def checked(sh, name, one=False):
 ss=sol(sh)
 if not ss or (one and len(ss)!=1) or not all(BRepCheck_Analyzer(x).IsValid() for x in ss):
  raise ValueError(f'{name}: failed solid check count={len(ss)}')
 return sh
def bmake(Mode,x,y):
 op=Mode(); ls=TopTools_ListOfShape();ls.Append(x);ts=TopTools_ListOfShape();ts.Append(y)
 op.SetArguments(ls);op.SetTools(ts);op.SetFuzzyValue(1e-7);op.SetNonDestructive(True);op.SetRunParallel(False);op.Build()
 if not op.IsDone():raise ValueError(f'{Mode} not done')
 return op.Shape()
def subtract(sh,tool):
 if not overlap(shape_box(sh),shape_box(tool)):return sh
 return bmake(Cut,sh,tool)
def fuse(zz):
 sh=zz[0]
 for z in zz[1:]:sh=bmake(Fuse,sh,z)
 u=ShapeUpgrade_UnifySameDomain(sh,True,True,False);u.Build()
 return u.Shape()
def cyl(b,axis,r,t):
 return Cylinder(gp_Ax2(P(b),Q(axis)),r,t).Shape()
def readstep(path):
 r=STEPControl_Reader()
 if r.ReadFile(str(path))!=IFSelect_RetDone: raise ValueError(f'Cannot read {path.name}')
 r.TransferRoots()
 return r.OneShape()
def moved(sh,r,v):
 t=gp_Trsf();t.SetValues(*np.column_stack((r,v)).ravel().tolist())
 return Transform(sh,t,False).Shape()
def geom_export(path,objects):
 Interface_Static.SetCVal_s('write.step.schema','AP214')
 dc=TDocStd_Document(Ext('BinXCAF'));tools=XCAFDoc_DocumentTool.ShapeTool_s(dc.Main())
 colors=XCAFDoc_DocumentTool.ColorTool_s(dc.Main())
 root=tools.NewShape();TDataStd_Name.Set_s(root,Ext(path.stem))
 for name,x in objects.items():
  lab=tools.AddShape(x['shape'],False)
  col=PAL[x['color']]; cs=[int(col[i:i+2],16)/255 for i in (1,3,5)]
  colors.SetColor(lab,Quantity_Color(*cs,Quantity_TOC_RGB),XCAFDoc_ColorGen)
  TDataStd_Name.Set_s(lab,Ext(name))
  inst=tools.AddComponent(root,lab,TopLoc_Location())
  TDataStd_Name.Set_s(inst,Ext(name))
 tools.UpdateAssemblies()
 w=STEPCAFControl_Writer();w.SetColorMode(True);w.SetNameMode(True);assert w.Transfer(dc,STEPControl_AsIs)
 assert w.Write(str(path))==IFSelect_RetDone
 return path
def audit_pairs(objs,only=None):
 bb={n:shape_box(p['shape']) for n,p in objs.items()}
 hit=[];miss=0;unresolved=[];num=0;clean=[]
 for a,b in itertools.combinations(objs,2):
  if only and not only(a,b): continue
  if not overlap(bb[a],bb[b]):miss+=1;continue
  num+=1
  try:
   c=bmake(Common,objs[a]['shape'],objs[b]['shape'])
   solids=sol(c)
   v=sum(abs(massprops(w)[0]) for w in solids)
   if not math.isfinite(v):raise ValueError('nonfinite common volume')
   if v>0.005:hit.append({'a':a,'b':b,'mm3':round(v,6)})
   else:clean.append([a,b])
  except Exception as e:unresolved.append([a,b,str(e)])
 return {'tested':num,'AABB_pruned':miss,'overlap_count':len(hit),'overlap':sorted(hit,key=lambda h:-h['mm3']),'unresolved':unresolved,'zero_to_0p005_mm3_candidates':clean}

