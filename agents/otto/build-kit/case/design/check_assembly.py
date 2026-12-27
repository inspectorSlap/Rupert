import bpy,bmesh,json,math
from pathlib import Path
from mathutils import Vector
ROOT=Path(__file__).resolve().parents[1];bpy.ops.wm.open_mainfile(filepath=str(ROOT/'OttoCase_v09.blend'))
parts=[o for o in bpy.data.objects if o.type=='MESH' and (o.name.startswith('frame_') or o.name in ('wall_spine','raceway_adapter_30x15'))];frames=[o for o in parts if o.name.startswith('frame_')];refs=[o for o in bpy.data.objects if o.name.startswith('REFERENCE')];sp=bpy.data.objects['wall_spine'];adapter=bpy.data.objects['raceway_adapter_30x15'];failures=[];checks=0
# True mesh intersection, including travel poses. Values below .02 mm3 are numerical noise.
def overlap(a,b,delta=(0,0,0)):
 global checks
 checks+=1;o=a.copy();o.data=a.data.copy();bpy.context.collection.objects.link(o);o.location+=Vector(delta);bpy.context.view_layer.objects.active=o
 m=o.modifiers.new('check','BOOLEAN');m.operation='INTERSECT';m.solver='EXACT';m.object=b;bpy.ops.object.modifier_apply(modifier=m.name)
 bm=bmesh.new();bm.from_mesh(o.data);v=abs(bm.calc_volume());bm.free();bpy.data.objects.remove(o,do_unlink=True);return v
def check(a,b,delta=(0,0,0),kind='static'):
 v=overlap(a,b,delta)
 if v>.02:failures.append(dict(kind=kind,a=a.name,b=b.name,delta=delta,volume_mm3=round(v,4)))
 return v
for i,a in enumerate(parts):
 for b in parts[i+1:]+refs:check(a,b)
for j in json.loads((ROOT/'design/joints.json').read_text()):
 a,b=bpy.data.objects[j['male']],bpy.data.objects[j['female']]
 for step in range(1,25):check(a,b,tuple(-step*.5*x for x in j['u']),'sleeve insertion')
 # Verify standard nut can enter the larger channel along local V.
 bpy.ops.mesh.primitive_cylinder_add(vertices=6,radius=5.5/math.sqrt(3),depth=2.4);nut=bpy.context.object;nut.name='M3 nut loading envelope'
 for p in nut.data.vertices:
  x,y,z=p.co;p.co=Vector(j['origin'])+Vector(j['u'])*(6+x)+Vector(j['v'])*y+Vector((0,0,13.4+z))
 for step in range(25):check(nut,b,tuple(step*.5*x for x in j['v']),'nut entry')
 bpy.data.objects.remove(nut,do_unlink=True)
# The monitor and its electronics move with the frame. Pi stays on the spine.
pi=bpy.data.objects['REFERENCE Pi and wires 150x160x30']
attached=frames+[o for o in refs if o!=pi]
for step in range(29):
 for a in attached:
  check(a,adapter,(0,step*.5,0),'adapter clearance during slide');check(a,sp,(0,step*.5,0),'wall docking slide');check(a,pi,(0,step*.5,0),'Pi clearance during slide')
for step in range(1,31):
 for a in attached:check(a,adapter,(0,14,-step),'adapter clearance during approach');check(a,sp,(0,14,-step),'wall docking approach');check(a,pi,(0,14,-step),'Pi approach')
for step in range(41):
 for b in [sp]:check(adapter,b,(0,-step*.5,0),'adapter insertion')
# Raceway exterior extends up inside the adapter, below its closed end.
bpy.ops.mesh.primitive_cube_add(size=1,location=(0,-163,37.5));r=bpy.context.object;r.name='30x15 raceway';r.dimensions=(30,54,15);bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
for b in parts:check(r,b,kind='raceway fit')
bpy.data.objects.remove(r,do_unlink=True)
(ROOT/'design/assembly_validation.json').write_text(json.dumps(dict(check_count=checks,failures=failures),indent=2));print('CHECKS',checks,'FAILURES',json.dumps(failures),flush=True)
assert not failures
