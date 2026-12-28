"""OttoCase v09 — six-part full assembly. Dimensions in millimetres."""
import bpy,bmesh,math,json,struct
from pathlib import Path
from mathutils import Vector,Matrix
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'exports'
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
scene=bpy.context.scene
scene.unit_settings.system='METRIC';scene.unit_settings.scale_length=.001;scene.unit_settings.length_unit='MILLIMETERS'
parts=[];reports=[];blockers={};placements={};joint_specs=[]
def material(name,color):
 m=bpy.data.materials.new(name);m.diffuse_color=(*color,1);return m
frame_mat=material('Graphite frame',(.13,.19,.22));spine_mat=material('Wall spine',(.3,.39,.43));accent=material('Cable adapter',(.72,.31,.12));metal=material('Screen reference',(.47,.52,.54));glass=material('Glass',(.025,.065,.08));pi_mat=material('Pi clearance envelope',(.64,.18,.15))
def box(name,lo,hi,mat=None):
 bpy.ops.mesh.primitive_cube_add(size=1,location=tuple((a+b)/2 for a,b in zip(lo,hi)));o=bpy.context.object;o.name=name;o.dimensions=tuple(b-a for a,b in zip(lo,hi));bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
 if mat:o.data.materials.append(mat)
 return o
def boolean(o,t,op='DIFFERENCE'):
 bpy.context.view_layer.objects.active=o;m=o.modifiers.new(op,'BOOLEAN');m.operation=op;m.solver='EXACT';m.object=t;bpy.ops.object.modifier_apply(modifier=m.name);bpy.data.objects.remove(t,do_unlink=True)

def cut(o,lo,hi):boolean(o,box('cut',lo,hi))
def add(o,lo,hi):boolean(o,box('add',lo,hi),'UNION')
def cylinder(name,center,diam,depth,axis='Z',vertices=64):
 bpy.ops.mesh.primitive_cylinder_add(vertices=vertices,radius=diam/2,depth=depth,location=center,rotation=((math.pi/2,0,0) if axis=='Y' else (0,0,0)));o=bpy.context.object;o.name=name;return o
def hole(o,x,y,z0,z1,d):boolean(o,cylinder('hole',(x,y,(z0+z1)/2),d,z1-z0))
def poly_prism(name,points,axis,lo,hi):
 def pt(p,d):return (p[0],p[1],d) if axis=='Z' else ((p[0],d,p[1]) if axis=='Y' else (d,p[0],p[1]))
 n=len(points);vs=[pt(p,d) for d in (lo,hi) for p in points];fs=[tuple(range(n-1,-1,-1)),tuple(range(n,2*n))]+[(i,(i+1)%n,(i+1)%n+n,i+n) for i in range(n)]
 me=bpy.data.meshes.new(name);me.from_pydata(vs,[],fs);me.update();o=bpy.data.objects.new(name,me);bpy.context.collection.objects.link(o);normals(o);return o
def normals(o):
 bm=bmesh.new();bm.from_mesh(o.data);bmesh.ops.remove_doubles(bm,verts=list(bm.verts),dist=.0001);bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces));bm.to_mesh(o.data);bm.free()
def finish(o):parts.append(o);return o
base=box('frame master',(-233,-147,0),(233,147,45),frame_mat)
cut(base,(-214.5,-126,-1),(214.5,126,2));cut(base,(-217.5,-129,2),(217.5,129,9));cut(base,(-230,-144,9),(230,144,46))
cut(base,(-230,-62,2),(-217.4,-14,25))
cut(base,(-20,-148,21.5),(20,-126,46))
# Through-shell airflow: the back plate sits against the wall, so exhaust must reach the top edge.
for x in (-190,-170,-150,-130,-110,-90,80,100,120,140,185,205):
 cut(base,(x-3,143.8,14),(x+3,148,30))
 cut(base,(x-3,-148,24),(x+3,-143.8,40))
# Top-access hole for the removable anti-lift stop screw.
boolean(base,cylinder('top driver access',(165,146,38),7,8,'Y'))
for sx in (-1,1):
 for sy in (-1,1):add(base,(210 if sx>0 else -223,sy*85-7,8.8),(223 if sx>0 else -210,sy*85+7,11))
quarters={}
for sx,sy,label in [(-1,1,'TL'),(1,1,'TR'),(-1,-1,'BL'),(1,-1,'BR')]:
 o=base.copy();o.data=base.data.copy();bpy.context.collection.objects.link(o)
 boolean(o,box('quadrant',(-234 if sx<0 else 0,-148 if sy<0 else 0,-1),(0 if sx<0 else 234,0 if sy<0 else 148,46)),'INTERSECT');o.name='frame_'+label;quarters[label]=o
 cx=-12 if sx<0 else 165;cy=85 if sy>0 else -113
 xmin,xmax=(-231,1) if sx<0 else (153,231)
 add(o,(xmin,cy-9,24),(xmax,cy+9,31))
 # 45-degree root grows from the rim; no trapped support beneath the beam root.
 pts=[(-230.5,8.5),(-215,24),(-230.5,24)] if sx<0 else [(230.5,8.5),(215,24),(230.5,24)]
 boolean(o,poly_prism('beam root ramp',pts,'Y',cy-9,cy+9),'UNION')
 add(o,(cx-5,cy-4,30),(cx+5,cy+4,38));add(o,(cx-8,cy-6,38),(cx+8,cy+6,41))
 # A tapered head underside grows from the stem without support trapped on the beam.
 vs=[(cx+sx*dx,cy+sy*dy,z) for dx,dy,z in [(5,4,34.99),(8,6,38.1)] for sx,sy in [(-1,-1),(1,-1),(1,1),(-1,1)]]
 me=bpy.data.meshes.new('docking head taper');me.from_pydata(vs,[],[(3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]);me.update();t=bpy.data.objects.new('head taper',me);bpy.context.collection.objects.link(t);normals(t);boolean(o,t,'UNION')
 finish(o)
bpy.data.objects.remove(base,do_unlink=True)
def sleeve(male,female,origin,u,v):
 def transform(o):
  for vert in o.data.vertices:
   p=o.matrix_world@vert.co;vert.co=Vector(origin)+Vector(u)*p.x+Vector(v)*p.y+Vector((0,0,1))*p.z
  o.matrix_world=Matrix.Identity(4);normals(o);return o
 def bx(lo,hi):return transform(box('joint geometry',lo,hi))
 boolean(male,bx((-20,-8.99,0),(0,8.99,16)),'UNION');boolean(male,bx((-.5,-5.85,3.15),(11,5.85,10.85)),'UNION')
 vs=[]
 for x,dy,dz in [(10.9,5.85,0),(12,5.35,.5)]:vs += [(x,-dy,3.15+dz),(x,dy,3.15+dz),(x,dy,10.85-dz),(x,-dy,10.85-dz)]
 me=bpy.data.meshes.new('lead');me.from_pydata(vs,[],[(3,2,1,0),(4,5,6,7),(0,1,5,4),(1,2,6,5),(2,3,7,6),(3,0,4,7)]);me.update();lead=bpy.data.objects.new('lead',me);bpy.context.collection.objects.link(lead);boolean(male,transform(lead),'UNION')
 boolean(female,bx((.01,-8.99,0),(28,8.99,16)),'UNION');boolean(female,transform(cylinder('boss',(6,0,18),10,6)),'UNION')
 boolean(female,bx((-1,-6,3),(12.4,6,11)))
 boolean(female,transform(cylinder('nut pocket',(6,0,13.4),12/math.sqrt(3),3,vertices=6)))
 boolean(female,bx((2.95,0,11.9),(9.05,10,14.9)))
 # Slight flare at the accessible inside edge.
 flare=poly_prism('nut entry lead',[(2.95,7.5),(9.05,7.5),(9.55,10),(2.45,10)],'Z',11.9,14.9);boolean(female,transform(flare))
 boolean(female,transform(cylinder('shaft',(6,0,16),3.6,12)));boolean(female,transform(cylinder('head',(6,0,19.1),6.5,5.8)))
 # Solid 45-degree ramps support raised bodies over the front rim.
 if origin[2]>0:
  for target,start,end in [(male,-19.99,-.01),(female,.02,27.99)]:
   if target==male and origin[0]<-200:start=-14  # Preserve the measured side-cable bend.
   ramp=poly_prism('sleeve root ramp',[(-6.5,-15.5),(8.99,0),(-6.5,0.1)],'X',start,end);boolean(target,transform(ramp),'UNION')
 # Mark only internal cavities as support-free; tongue support remains enabled.
 for lo,hi in [((-.02,-6,2.99),(12.42,6,11.01)),((2.4,-3.6,11.89),(9.6,10,14.91))]:
  b=bx(lo,hi);blockers.setdefault(female.name,[]).append([list(b.matrix_world@p.co) for p in b.data.vertices]);bpy.data.objects.remove(b,do_unlink=True)
 joint_specs.append(dict(male=male.name,female=female.name,origin=origin,u=u,v=v))
sleeve(quarters['TL'],quarters['TR'],(0,138,24),(1,0,0),(0,-1,0))
sleeve(quarters['BL'],quarters['BR'],(0,-138,0),(1,0,0),(0,1,0))
sleeve(quarters['BL'],quarters['TL'],(-224,0,24),(0,1,0),(1,0,0))
sleeve(quarters['BR'],quarters['TR'],(224,0,24),(0,1,0),(-1,0,0))
sp=box('wall_spine',(-25,-120,41),(178,117,45),spine_mat);add(sp,(-20,-130,41),(60,-113,45))
for x in (20,145):
 for y in (-105,105):
  hole(sp,x,y,40,46,5.5);bpy.ops.mesh.primitive_cone_add(vertices=48,radius1=5.2,radius2=2.75,depth=2.45,location=(x,y,42.125));boolean(sp,bpy.context.object)
for x in (30,52,74,96,118,140):
 for y in (-60,-30,0,30,60):cut(sp,(x-5,y-9,40),(x+5,y+9,46))
for x in (5,165):
 for y in (-45,45):cut(sp,(x-2,y-9,40),(x+2,y+9,46))
add(sp,(4,-89,11),(8,74,42));add(sp,(162,-89,11),(166,74,42));add(sp,(4,-89,11),(166,-85,42));cut(sp,(67,-90,10),(103,-84,40))
for cx in (-12,165):
 for cy in (-113,85):
  add(sp,(cx-13,cy-10,31),(cx+13,cy+20,42))
  cut(sp,(cx-8.3,cy-6.3,35),(cx+8.3,cy+20.5,41.5));cut(sp,(cx-5.3,cy-6.3,30),(cx+5.3,cy+20.5,41.5));cut(sp,(cx-8.3,cy+7.7,30),(cx+8.3,cy+20.5,41.5))
# One removable M3x20 stop prevents the 14 mm upward disengagement movement.
add(sp,(152,105.5,31),(178,116.5,42))
boolean(sp,cylinder('stop nut',(165,110,38),12/math.sqrt(3),3,'Y',6));cut(sp,(161.95,108.5,30),(168.05,111.5,38))
boolean(sp,cylinder('stop shank',(165,105,38),3.6,27,'Y'));boolean(sp,cylinder('stop head',(165,116,38),6.5,6,'Y'))
# Both rails lie to the right of the lower docking receiver. Cable outlet stays centered.
for cx in (24,48):boolean(sp,poly_prism('adapter rail',[(cx-4,37.5),(cx+4,37.5),(cx+2,41.5),(cx-2,41.5)],'Y',-128,-115),'UNION')
finish(sp)
a=box('raceway_adapter_30x15',(-19,-156,26),(19,-125,40.8),accent);add(a,(17,-129.8,34),(55,-113,40.8));cut(a,(-16,-157,28),(16,-112,46))
for cx in (24,48):boolean(a,poly_prism('rail socket',[(cx-4.25,37.25),(cx+4.25,37.25),(cx+2.25,41.75),(cx-2.25,41.75)],'Y',-128.3,-112))
finish(a)
# Print exports have the bed orientation baked in; never auto-orient these.
for o in parts:
 normals(o);me=o.data;me.calc_loop_triangles();rot=Matrix.Identity(4)
 if o==sp:rot=Matrix.Rotation(math.pi/2,4,'Z')@Matrix.Rotation(math.pi,4,'X')
 if o==a:rot=Matrix.Rotation(math.pi/2,4,'X')
 ps=[rot@o.matrix_world@p.co for p in me.vertices];low=Vector(tuple(min(p[i] for p in ps) for i in range(3)));high=Vector(tuple(max(p[i] for p in ps) for i in range(3)));ps=[p-low for p in ps]
 with (OUT/'parts'/(o.name+'.stl')).open('wb') as f:
  f.write(b'OttoCase v09 mm print orientation'.ljust(80,b' '));f.write(struct.pack('<I',len(me.loop_triangles)))
  for t in me.loop_triangles:
   p,q,r=[ps[i] for i in t.vertices];n=(q-p).cross(r-p).normalized();f.write(struct.pack('<12fH',*n,*p,*q,*r,0))
 bm=bmesh.new();bm.from_mesh(me);bad=sum(not e.is_manifold for e in bm.edges);unseen=set(bm.verts);components=0
 while unseen:
  components+=1;stack=[unseen.pop()]
  while stack:
   for e in stack.pop().link_edges:
    for v in e.verts:
     if v in unseen:unseen.remove(v);stack.append(v)
 volume=abs(bm.calc_volume());bm.free();dims=list(high-low)
 reports.append(dict(name=o.name,print_dimensions_mm=[round(x,3) for x in dims],nonmanifold_edges=bad,connected_components=components,volume_mm3=round(volume,2),fits_CORE_One=dims[0]<=250.01 and dims[1]<=220.01 and dims[2]<=270,triangles=len(me.loop_triangles)))
 placements[o.name]=dict(rotation=[list(row) for row in rot],offset=list(low),blockers=[[[float(x) for x in rot@Vector(p)-low] for p in b] for b in blockers.get(o.name,[])])
(ROOT/'design/mesh_validation.json').write_text(json.dumps(reports,indent=2));(ROOT/'design/print_metadata.json').write_text(json.dumps(placements,indent=2));(ROOT/'design/joints.json').write_text(json.dumps(joint_specs,indent=2))
refs=bpy.data.collections.new('REFERENCE ONLY - NOT PRINTABLE');scene.collection.children.link(refs)
def reference(o):
 for c in list(o.users_collection):c.objects.unlink(o)
 refs.objects.link(o);return o
reference(box('REFERENCE panel',(-216.5,-128,3),(216.5,128,8),metal));reference(box('REFERENCE glass',(-214,-125,2.1),(214,125,3),glass))
reference(box('REFERENCE Pi and wires 150x160x30',(10,-85,11),(160,75,41),pi_mat));reference(box('REFERENCE controller keepout - footprint assumed',(-210,-115,8),(0,115,23),accent));reference(box('REFERENCE side cable',(-226.5,-58,5),(-216.5,-18,23),accent))
scene.render.engine='CYCLES';scene.cycles.samples=16;scene.world.color=(.13,.15,.17);scene.render.resolution_x=1500;scene.render.resolution_y=1000;scene.render.resolution_percentage=100
bpy.ops.object.camera_add();cam=bpy.context.object;cam.name='Assembly camera';scene.camera=cam;cam.data.type='ORTHO';cam.data.ortho_scale=610;cam.data.clip_end=5000
for pos,power,size in [((200,300,-450),20000000,400),((-350,200,450),18000000,350),((250,-300,350),10000000,300)]:
 bpy.ops.object.light_add(type='AREA',location=pos);l=bpy.context.object;l.data.energy=power;l.data.size=size;l.rotation_euler=(Vector((0,0,30))-l.location).to_track_quat('-Z','Y').to_euler()
cam.location=(380,260,650);direction=(Vector((0,0,25))-cam.location).normalized();right=direction.cross(Vector((0,1,0))).normalized();up=right.cross(direction);cam.rotation_euler=Matrix((right,up,-direction)).transposed().to_euler()
for area in bpy.context.screen.areas:
 if area.type=='VIEW_3D':area.spaces.active.clip_end=5000;area.spaces.active.region_3d.view_distance=650;area.spaces.active.region_3d.view_location=(0,0,20)
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'OttoCase_v09.blend'))
print('MESH VALIDATION',json.dumps(reports));assert all(r['nonmanifold_edges']==0 and r['connected_components']==1 and r['fits_CORE_One'] for r in reports)
