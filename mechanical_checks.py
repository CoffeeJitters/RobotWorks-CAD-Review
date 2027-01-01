"""Read-only, revision-bound mechanical screening. Never modifies CAD.
PASS is limited to an explicitly named test; UNKNOWN is not a fabrication pass.
"""
from pathlib import Path
import json, math, copy
import numpy as np
from geom import audit_pairs, massprops, moved, shape_box, bmake, Common, Box, P

def result(name,status,summary,limits):
    return dict(name=name,status=status,summary=summary,limits=limits)

def profile_for(directory,data):
    hashes={n:v['sha256'] for n,v in data.items()}
    # A revision may supply an explicitly authored, hash-bound model definition.
    sources=[directory/'mechanical_profile.json']
    for p in sources:
        if p.is_file():
            try:
                q=json.loads(p.read_text(encoding='utf-8-sig'))
                if q.get('version')==1 and q.get('hashes')==hashes:
                    # Only internally archived, matched engineering evidence is trusted.
                    if p.parent==directory:
                        q.pop('motion_evidence',None); q.pop('assembly_evidence',None)
                    return q
            except (ValueError,OSError):pass
    return None

def rotation(axis,deg):
    u=np.asarray(axis,float); n=np.linalg.norm(u)
    if n<1e-9 or not np.isfinite(n):raise ValueError('Invalid joint axis')
    x,y,z=u/n
    K=np.array([[0,-z,y],[z,0,-x],[-y,x,0]])
    a=math.radians(deg)
    return np.eye(3)+math.sin(a)*K+(1-math.cos(a))*(K@K)

def motion_check(data,p):
    if not p or not p.get('joint'):
        return result('Joint motion','UNKNOWN','No exact revision-bound joint axis, moving-part list or range.','Author joint definitions; never infer motion from visible shape.')
    j=p['joint'];g=set(j['moving']);angles=j['angles_deg']
    if not g or not g.issubset(data) or not angles or len(angles)>37:raise ValueError('Invalid motion recipe')
    cov=p.get('motion_coverage')
    def sweep_bounds(a,b,step):
        n=max(1,int(math.ceil((b-a)/step)));return [float(x) for x in np.linspace(a,b,n+1)]
    def transform(data,group,axis,center,angle):
        if abs(angle)<1e-12:return data
        c=np.asarray(center,float);r=rotation(axis,angle);off=c-r@c
        return {n:({**v,'shape':moved(v['shape'],r,off)} if n in group else v) for n,v in data.items()}
    def record(pose,only,label,angle):
        r=audit_pairs(pose,only)
        return {'label':label,'angle':angle,'tested':r['tested'],'overlap_count':r['overlap_count'],'overlap':r['overlap'],'unresolved':r['unresolved']}
    rows=[];stats=[]
    if p.get('chain_joints'):
        for joint in p['chain_joints']:
            group=set(joint['moving'])
            if not group or not group.issubset(data) or len(group)==len(data):raise ValueError('Invalid chain joint group')
            for deg in joint['angles_deg']:
                rows.append(record(transform(data,group,joint['axis'],joint['center_mm'],deg),lambda x,y:(x in group)!=(y in group),joint['name'],deg))
            stats.append(f"{joint['name']} {len(joint['angles_deg'])} poses")
        coverage='five nominal positioning axes; independent discrete samples only; powered jaws, combined poses, and assembly not certified'
    elif cov:
        yaw_group={n for n,v in data.items() if v['role'] in cov['yaw_moving_roles']}
        if not yaw_group or not g.issubset(yaw_group) or len(yaw_group)==len(data):raise ValueError('Invalid base/shoulder group partition')
        step=float(cov['independent_step_deg'])
        if not 1<=step<=30:raise ValueError('Invalid motion sample increment')
        pitch=sweep_bounds(min(angles),max(angles),step);yaw=sweep_bounds(*cov['yaw_range_deg'],step)
        if len(pitch)>37 or len(yaw)>37:raise ValueError('Motion sample range exceeds bounds')
        for deg in pitch:
            rows.append(record(transform(data,g,j['axis'],j['center_mm'],deg),lambda x,y:(x in g)!=(y in g),'shoulder pitch',deg))
        stats.append(f"shoulder pitch {len(pitch)} poses ({min(pitch):g} to {max(pitch):g} deg)")
        for deg in yaw:
            rows.append(record(transform(data,yaw_group,cov['yaw_axis'],cov['yaw_center_mm'],deg),lambda x,y:(x in yaw_group)!=(y in yaw_group),'base yaw',deg))
        stats.append(f"base yaw {len(yaw)} poses ({min(yaw):g} to {max(yaw):g} deg)")
        # At the four combined end-stop configurations, check the additional
        # relative motion of pitch-moving parts against the fixed base.
        corners=[(y,z) for y in [min(yaw),max(yaw)] for z in [min(pitch),max(pitch)]]
        fixed=set(data)-yaw_group
        for ya,pi in corners:
            pose=transform(transform(data,g,j['axis'],j['center_mm'],pi),yaw_group,cov['yaw_axis'],cov['yaw_center_mm'],ya)
            rows.append(record(pose,lambda x,y:(x in g and y in fixed) or (y in g and x in fixed),'combined', [ya,pi]))
        stats.append(f"{len(corners)} combined yaw/pitch end-stop poses")
        coverage='two nominal joints; independent sweeps at <=10 degree increments and combined end stops'
    else:
        # Generic authored profile: fresh tests for its specified joint samples.
        for deg in angles:rows.append(record(transform(data,g,j['axis'],j['center_mm'],deg),lambda x,y:(x in g)!=(y in g),j['name'],deg))
        stats.append(f"{j['name']}: {len(angles)} poses ({min(angles):g} to {max(angles):g} deg)")
        coverage='one explicitly defined joint only'
    collisions=sum(r['overlap_count'] for r in rows);unresolved=sum(len(r['unresolved']) for r in rows)
    status='FAIL' if collisions else ('UNKNOWN' if unresolved else 'PASS')
    summary='; '.join(stats)+f". {sum(r['tested'] for r in rows)} exact pairs, {collisions} overlaps, {unresolved} unresolved. Fresh native intersection checks."
    out=result('Joint motion (sampled)',status,summary,'Coverage: '+coverage+'. Not a continuous swept-volume guarantee; intermediate combinations, physical servo limits, wiring and future joints remain unverified.')
    out['coverage']={'poses':len(rows),'pairs':sum(r['tested'] for r in rows),'collisions':collisions,'unresolved':unresolved}
    if collisions:
        all_hits=[{**hit,'pose':r['label'],'angle':r['angle']} for r in rows for hit in r['overlap']]
        out['topCollisions']=sorted(all_hits,key=lambda h:-h['mm3'])[:8];out['affectedComponents']=sorted({h[k] for h in all_hits for k in ['a','b']})
    return out

def torque_check(data,p,specs=None):
    if not p or not p.get('joint') or not p.get('assumptions'):
        return result('Torque','UNKNOWN','No defined joint, payload and mass assumptions for this revision.','Requires actual motor continuous torque, load, mass and speed.')
    j=p['joint']; a=p['assumptions']; center=np.array(j['center_mm'],float);axis=np.array(j['axis'],float);axis/=np.linalg.norm(axis)
    moment=np.zeros(3); mass=0.
    for n in j['moving']:
        v=data[n]
        density=a['PLA_g_cm3'] if v['printed'] else a.get(v['color']+'_g_cm3')
        if not density:return result('Torque','UNKNOWN',f'Missing mass/density for {n}.','No unverified hardware masses substituted.')
        vol,com=massprops(v['shape']); kg=a.get('massOverrideG',{}).get(n,vol*density/1000)/1000
        mass+=kg;moment+=kg*(com-center)/1000
    payload=j['payload_g']/1000
    moment+=payload*(np.array(j['payload_point_mm'],float)-center)/1000
    # Conservative worst gravity moment over all revolute angles, in N m.
    perpendicular=moment-axis*np.dot(moment,axis)
    gravity=np.array([0,0,-9.80665])
    peak=float(np.linalg.norm(perpendicular)*np.linalg.norm(np.cross(gravity,axis)))
    angles=j['angles_deg']
    sampled=max(abs(float(np.dot(axis,np.cross(rotation(axis,q)@moment,gravity)))) for q in angles)
    stall=j.get('nominal_stall_nm');cont=j.get('continuous_nm');cfg=specs or {}
    pct=cfg.get('stallLimitPct',30.);factor=cfg.get('loadFactor',1.)
    demand=peak*factor
    s=f"Moving modeled mass {1000*mass:.1f} g + {j['payload_g']:g} g payload; sampled {sampled:.3f} N m; worst gravity bound {peak:.3f} N m; design demand {demand:.3f} N m (load factor {factor:g})."
    threshold=stall*pct/100 if stall else None
    if threshold is not None:s+=f" {pct:g}% stall design limit: {threshold:.3f} N m ({100*demand/stall:.1f}% of stall used)."
    if cont:s+=f" Supplied continuous rating {cont:.3f} N m."
    else:s+=" Continuous rating unverified."
    bound=min(x for x in [threshold,cont] if x is not None) if threshold is not None or cont is not None else None
    status='UNKNOWN' if bound is None else ('FAIL' if demand>=bound else 'PASS')
    out=result('Torque (configured design screen)',status,s,'User-configured stall fraction and load factor are engineering screening criteria, not a physical continuous-duty guarantee. Assumed/modeled masses and incomplete arm loads; thermal duty, actual friction and speed remain unverified.')
    motor=j.get('motor_component')
    if status=='FAIL':
        out['affectedComponents']=[n for n in j.get('affected_components',[]) if n in data]
        out['overloadedMotors']=[motor] if motor in data else []
    out['metrics']={'demandNm':demand,'stallNm':stall,'limitNm':threshold,'effectiveLimitNm':bound,'continuousNm':cont,'motor':motor,'loadFactor':factor}
    return out

def strength_check(data,p,specs=None):
    if not p or not p.get('strength') or not p.get('joint'):
        return result('Structural strength','UNKNOWN','No documented load case and section geometry for this revision.','Requires material allowables and structural model; no fabrication claim.')
    s=p['strength'];j=p['joint'];v=data[s['component']]['shape'];z=float(s['section_z_mm']);b=float(s['section_width_y_mm']);h=float(s['section_width_x_mm'])
    box=shape_box(v);lo=box[0]-1;hi=box[1]+1
    # Confirm documented rectangular section against actual native B-rep.
    slab=bmake(Common,v,Box(P([lo[0],lo[1],z-.05]),P([hi[0],hi[1],z+.05])).Shape())
    volume,_=massprops(slab);area=volume/.1
    if abs(area-b*h)>max(.5,.01*b*h):
        return result('Structural strength','UNKNOWN',f'Section shape mismatch: measured {area:.1f} mm2 vs configured {b*h:.1f} mm2.','Reauthor section/load case before using beam estimate.')
    above=bmake(Common,v,Box(P([lo[0],lo[1],z]),P(hi)).Shape());vol,com=massprops(above)
    kg=vol*p['assumptions']['PLA_g_cm3']/1e6;payload=j['payload_g']/1000
    m_Nmm=9.80665*(kg*max(0.,com[2]-z)+payload*max(0.,j['payload_point_mm'][2]-z))
    cfg=specs or {};factor=cfg.get('loadFactor',1.);fos=cfg.get('strengthSafetyFactor',2.)
    modulus=b*h*h/6.;stress=m_Nmm*factor/modulus
    allow=cfg.get('materialStrengthMpa');E=cfg.get('elasticModulusMpa');max_def=cfg.get('maxDeflectionMm')
    design_allow=allow/fos if allow is not None else None
    L=max(0.,j['payload_point_mm'][2]-z);I=b*h**3/12
    # Conservative point-force model for the distal segment plus distributed self-weight represented at its far end.
    tip_def=9.80665*(kg+payload)*factor*L**3/(3*E*I) if E else None
    summary=f"Measured section {area:.1f} mm2; illustrative upper-link bending stress {stress:.3f} MPa ({j['payload_g']:g} g payload, factor {factor:g})."
    if design_allow is not None:summary+=f" Configured strength {allow:g} MPa / safety factor {fos:g} = {design_allow:.3f} MPa allowable."
    else:summary+=" Material strength not supplied."
    if tip_def is not None:summary+=f" Modeled distal beam deflection {tip_def:.4f} mm."
    fail=(design_allow is not None and stress>design_allow) or (tip_def is not None and max_def is not None and tip_def>max_def)
    status='FAIL' if fail else 'UNKNOWN'
    out=result('Structural strength (beam screen)',status,summary,'Single straight section only, even when inputs are supplied. No complete FEA, anisotropy, bearing-mount/yoke stresses, fastener strength, fatigue or verified load transfer.')
    if fail:out['affectedComponents']=[s['component']]
    return out

def assembly_check(data,p):
    if not p:
        return result('Assembly sequence','UNKNOWN','No revision-bound insertion paths or assembly plan.','Requires installation order, clearances, tool access and connector retention.')
    e=p.get('assembly_evidence')
    if e:
        rows=e['tests'];source='Exact path evidence, all part SHA-256 hashes matched'
    elif p.get('assembly_steps'):
        rows=[];source='Fresh native path samples'
        if len(p['assembly_steps'])>30 or any(len(s['offsets_mm'])>50 or not s['offsets_mm'] for s in p['assembly_steps']):raise ValueError('Assembly plan exceeds audit bounds or has no samples')
        for step in p['assembly_steps']:
            mov=set(step['moving']);fixed=set(step['fixed'])
            if not mov or not mov.issubset(data) or not fixed.issubset(data) or mov&fixed:raise ValueError('Invalid insertion groups')
            poses=[]
            fixedShapes={n:data[n] for n in fixed}
            for n,transform in step.get('fixedTransforms',{}).items():
                if n not in fixed:raise ValueError('Invalid fixed transform')
                R=rotation(transform['axis'],transform['angle_deg']);center=np.asarray(transform['center_mm'],float)
                fixedShapes[n]={**data[n],'shape':moved(data[n]['shape'],R,center-R@center)}
            for offset in step['offsets_mm']:
                pose=dict(fixedShapes)
                pose.update({n:{**data[n],'shape':moved(data[n]['shape'],np.eye(3),np.asarray(offset,float))} for n in mov})
                q=audit_pairs(pose,lambda a,b:(a in mov)!=(b in mov))
                poses.append(q)
            rows.append({'sequence':step['name'],'poses':poses,'sampled':len(poses),'passed':sum(not t['overlap_count'] and not t['unresolved'] for t in poses)})
    else:
        return result('Assembly sequence','UNKNOWN','No insertion plans supplied.','Requires explicit parts, sequence, tools and insertion paths.')
    samples=sum(r['sampled'] for r in rows);passed=sum(r['passed'] for r in rows)
    collisions=sum(q['overlap_count'] for r in rows for q in r['poses']); unresolved=sum(len(q['unresolved']) for r in rows for q in r['poses'])
    status='FAIL' if collisions else ('UNKNOWN' if unresolved or passed!=samples else 'PASS')
    return result('Assembly sequence (sampled)',status,f"{passed}/{samples} poses across {len(rows)} installation paths; {collisions} overlaps, {unresolved} unresolved. {source}.",'Discrete nominal installation paths only. Continuous clearances, fastener retention, screwdriver access, wire routing and physical assembly unverified.')

def thickness_samples(tri,norm,areas,count=48):
    # Approximate ray distances through tessellated part, inward from distributed
    # triangle centroids; risk screening, not exact minimum wall thickness.
    if not len(tri):return []
    total=areas.sum()
    if total<=0:return []
    idx=np.searchsorted(np.cumsum(areas),(np.arange(count)+.5)*total/count)
    a=tri[:,0];e1=tri[:,1]-a;e2=tri[:,2]-a
    ans=[]
    for k in np.unique(idx):
        d=-norm[k]; origin=tri[k].mean(axis=0)+d*.015
        p=np.cross(d,e2);det=np.einsum('ij,ij->i',e1,p)
        valid=np.abs(det)>1e-10; inv=np.zeros_like(det); inv[valid]=1/det[valid]
        t=origin-a;u=np.einsum('ij,ij->i',t,p)*inv
        q=np.cross(t,e1);vv=(q@d)*inv;dist=np.einsum('ij,ij->i',q,e2)*inv
        ok=valid&(u>=-1e-7)&(vv>=-1e-7)&(u+vv<=1+1e-7)&(dist>.02)
        if ok.any():ans.append(float(dist[ok].min()+.015))
    return ans

def cylindrical_radii(shape,center,axis):
    from geom import collection, TopAbs_FACE, TopoDS
    from OCP.BRepAdaptor import BRepAdaptor_Surface
    from OCP.GeomAbs import GeomAbs_Cylinder
    c=np.array(center,float);u=np.array(axis,float);u/=np.linalg.norm(u)
    radii=[]
    for f in collection(shape,TopAbs_FACE):
        a=BRepAdaptor_Surface(TopoDS.Face_s(f))
        if a.GetType()!=GeomAbs_Cylinder:continue
        cy=a.Cylinder();o=np.array(cy.Axis().Location().Coord());v=np.array(cy.Axis().Direction().Coord())
        if abs(np.dot(v,u))>1-.0001 and np.linalg.norm(np.cross(o-c,u))<.01:radii.append(cy.Radius())
    return radii

def fit_screen(data,p,specs=None):
    if not p or not p.get('fit_pairs'):return 'No defined hole/shaft tolerance pairs.'
    out=[]
    for spec in p['fit_pairs']:
        hr=cylindrical_radii(data[spec['hole']]['shape'],spec['center_mm'],spec['axis'])
        sr=cylindrical_radii(data[spec['shaft']]['shape'],spec['center_mm'],spec['axis'])
        h=next((r for r in hr if abs(2*r-spec['hole_nominal_mm'])<.01),None)
        t=next((r for r in sr if abs(2*r-spec['shaft_nominal_mm'])<.01),None)
        if h is None or t is None:out.append(spec['name']+' nominal cylinder not found');continue
        clear=2*(h-t);minclear=(specs or {}).get('holeClearanceMm',spec['screen_min_clearance_mm']);risk='below' if clear<minclear-1e-6 else 'meets'
        out.append(f"{spec['name']}: {clear:.2f} mm CAD diametral clearance, {risk} {minclear:.2f} mm configured screen")
    return '; '.join(out)+'. Physical tolerance unverified.'

def print_check(directory,data,p=None,specs=None):
    cfg=specs or {};size=np.array([cfg.get('bedXmm',256.),cfg.get('bedYmm',256.),cfg.get('bedZmm',256.)]);nozzle=cfg.get('nozzleMm',.4);minwall=cfg.get('minWallMm',2*nozzle);ang=cfg.get('overhangDeg',45.);layer=cfg.get('layerHeightMm',.2)
    m=json.loads((directory/'mesh.json').read_text());
    if {c['id']:c['sha256'] for c in m['components']}!={n:v['sha256'] for n,v in data.items()}:return result('Printability','UNKNOWN','Display tessellation does not match native STEP revision.','No stale mesh used.')
    buf=np.memmap(directory/'mesh.bin',dtype='<f4',mode='r').reshape(-1,6)
    fit=[];oversize=[];risks=[];samples=0;largest=0.;orient=[]
    for c in m['components']:
        n=c['id']
        if not data[n]['printed']:continue
        dim=np.ptp(shape_box(data[n]['shape']),axis=0);largest=max(largest,float(max(dim)))
        if np.all(dim<=size):fit.append(n)
        else:oversize.append(n)
        start=c['offset'];end=start+c['count'];t=buf[start:end,:3].astype(float).reshape(-1,3,3)
        normal=np.cross(t[:,1]-t[:,0],t[:,2]-t[:,0]); mag=np.linalg.norm(normal,axis=1)
        keep=mag>1e-9;t=t[keep];mag=mag[keep];normal=normal[keep]/mag[:,None];areas=mag/2
        if not len(t):continue
        dists=thickness_samples(t,normal,areas);samples+=len(dists)
        if dists and min(dists)<minwall:risks.append((n,min(dists)))
        # 6 cardinal orientations; exclude bed contact, estimate support-facing area.
        options=[]
        for u in np.vstack((np.eye(3),-np.eye(3))):
            z=t@u;floor=float(z.min())
            downward=(normal@u)<-math.cos(math.radians(ang))
            plate=z.max(axis=1)<=floor+layer
            options.append(float(areas[downward&~plate].sum()))
        orient.append((n,min(options)))
    count=len(fit)+len(oversize)
    if not count:return result('Printability','UNKNOWN','No parts are designated printed.','Check part classification.')
    s=f"{len(fit)}/{count} printed parts fit {size[0]:g} x {size[1]:g} x {size[2]:g} mm in CAD orientation; largest axis {largest:.1f} mm. {samples} wall-ray samples; {len(risks)} parts with a sampled distance < {minwall:g} mm. 6-axis {ang:g}-degree overhang screen. Nozzle {nozzle:g} mm, layer {layer:g} mm, infill {cfg.get('infillPct',20):g}% (slicer input only)."
    if oversize:s+=' Oversize: '+', '.join(oversize[:3])+'.'
    if risks:s+=' Thin-risk: '+', '.join(f'{n} {d:.2f} mm' for n,d in sorted(risks,key=lambda x:x[1])[:3])+'.'
    support=sorted(orient,key=lambda x:-x[1])
    if support:s+=f" Highest minimum support-facing area: {support[0][0]} {support[0][1]:.0f} mm2."
    s+=' '+fit_screen(data,p,specs)
    return result('Printability (geometry screen)','UNKNOWN',s,'Configured geometric screening only; sampled mesh rays approximate, not exhaustive. Axis-aligned fit is not all orientations. Layer/infill, bridges, extrusion, supports and tolerances need actual slicer/physical verification.')

def evaluate(directory,data,specs=None):
    p=profile_for(directory,data);cfg=specs or {}
    if p:
        p=copy.deepcopy(p);j=p.get('joint');a=p.get('assumptions')
        if j:
            if 'payloadG' in cfg:j['payload_g']=cfg['payloadG']
            if 'stallNm' in cfg and cfg['stallNm'] is not None:j['nominal_stall_nm']=cfg['stallNm']
            if 'continuousNm' in cfg:j['continuous_nm']=cfg['continuousNm']
        if a:
            for key,source in [('PLA_g_cm3','printedDensity'),('steel_g_cm3','steelDensity'),('brass_g_cm3','brassDensity')]:
                if source in cfg:a[key]=cfg[source]
    tasks=[('Joint motion',lambda:motion_check(data,p)),('Torque',lambda:torque_check(data,p,specs)),('Assembly sequence',lambda:assembly_check(data,p))]
    out=[]
    for name,fn in tasks:
        try:out.append(fn())
        except Exception as ex:out.append(result(name,'UNKNOWN','Check could not complete: '+str(ex)[:180],'No pass inferred.'))
    return out
