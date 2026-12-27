import bpy,bmesh,json,math
from pathlib import Path
from mathutils import Vector
ROOT=Path(__file__).resolve().parents[1];bpy.ops.wm.open_mainfile(filepath=str(ROOT/'OttoCase_v09.blend'));results=[]
def overlap(a,b):
 o=a.copy();o.data=a.data.copy();bpy.context.collection.objects.link(o);bpy.context.view_layer.objects.active=o;m=o.modifiers.new('check','BOOLEAN');m.operation='INTERSECT';m.solver='EXACT';m.object=b;bpy.ops.object.modifier_apply(modifier=m.name);bm=bmesh.new();bm.from_mesh(o.data);v=abs(bm.calc_volume());bm.free();bpy.data.objects.remove(o,do_unlink=True);return v
def cyl(c,d,h,axis='Z',n=64):
 bpy.ops.mesh.primitive_cylinder_add(vertices=n,radius=d/2,depth=h,location=c,rotation=(math.pi/2,0,0) if axis=='Y' else (0,0,0));return bpy.context.object
for j in json.loads((ROOT/'design/joints.json').read_text()):
 o=cyl((0,0,0),5.5,3)
 for p in o.data.vertices:
  x,y,z=p.co;p.co=Vector(j['origin'])+Vector(j['u'])*(6+x)+Vector(j['v'])*y+Vector((0,0,18.35+z))
 vs=[]
 for step in range(41):
  o.location.z=step*.5;vs.append(overlap(o,bpy.data.objects[j['female']]))
 results.append(dict(check='M3x6 head access '+j['female'],max_intersection_mm3=max(vs)));bpy.data.objects.remove(o,do_unlink=True)
sp=bpy.data.objects['wall_spine'];o=cyl((165,110,38),11/math.sqrt(3),2.4,'Y',6);vs=[]
for step in range(25):
 o.location.z=38-step*.5;vs.append(overlap(o,sp))
results.append(dict(check='M3 anti-lift nut entry',max_intersection_mm3=max(vs)));bpy.data.objects.remove(o,do_unlink=True)
o=cyl((165,141.5,38),6.5,57,'Y');vs=[overlap(o,p) for p in bpy.data.objects if p.type=='MESH' and (p.name.startswith('frame_') or p==sp)];results.append(dict(check='top screw and driver access',max_intersection_mm3=max(vs)));bpy.data.objects.remove(o,do_unlink=True)
# A tightened 20 mm shank must obstruct the lifted stud, but clear the seated one.
o=cyl((165,103,38),3,20,'Y');f=bpy.data.objects['frame_TR'];seated=overlap(o,f);f.location.y+=3;blocked=overlap(o,f);f.location.y-=3;results.append(dict(check='anti-lift screw',seated_intersection_mm3=seated,lifted_3mm_intersection_mm3=blocked));bpy.data.objects.remove(o,do_unlink=True)
(ROOT/'design/hardware_validation.json').write_text(json.dumps(results,indent=2));print(results);assert all(r.get('max_intersection_mm3',0)<.02 for r in results);assert seated<.02 and blocked>1
