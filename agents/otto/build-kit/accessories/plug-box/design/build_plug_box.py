"""Otto plug box v01. All geometry is in mm. Run with Blender --background --python."""
import bpy,bmesh,math,json,struct,zipfile
from pathlib import Path
from mathutils import Vector,Matrix
ROOT=Path(__file__).resolve().parents[1]
for d in ('exports','previews'): (ROOT/d).mkdir(exist_ok=True)
bpy.ops.object.select_all(action='SELECT');bpy.ops.object.delete(use_global=False)
s=bpy.context.scene;s.unit_settings.system='METRIC';s.unit_settings.scale_length=.001;s.unit_settings.length_unit='MILLIMETERS'
def mat(name,col):
 m=bpy.data.materials.new(name);m.diffuse_color=(*col,1);m.use_nodes=True;m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value=(*col,1);m.node_tree.nodes['Principled BSDF'].inputs['Roughness'].default_value=.6;return m
white=mat('Tray - warm white',(.73,.77,.79));orange=mat('Lid - orange for assembly clarity',(.9,.31,.065));grey=mat('REFERENCE power strip envelope',(.22,.29,.34));wood=mat('REFERENCE molding clearance',(.35,.25,.16))
def box(n,lo,hi,m=None):
 bpy.ops.mesh.primitive_cube_add(size=1,location=tuple((a+b)/2 for a,b in zip(lo,hi)));o=bpy.context.object;o.name=n;o.dimensions=tuple(b-a for a,b in zip(lo,hi));bpy.ops.object.transform_apply(location=False,rotation=False,scale=True)
 if m:o.data.materials.append(m)
 return o
def boolean(o,t,op='DIFFERENCE'):
 bpy.context.view_layer.objects.active=o;mod=o.modifiers.new(op,'BOOLEAN');mod.operation=op;mod.solver='EXACT';mod.object=t;bpy.ops.object.modifier_apply(modifier=mod.name);bpy.data.objects.remove(t,do_unlink=True)
def cut(o,lo,hi):boolean(o,box('tool',lo,hi))
def add(o,lo,hi):boolean(o,box('tool',lo,hi),'UNION')
def finish(o):
 bm=bmesh.new();bm.from_mesh(o.data);bmesh.ops.remove_doubles(bm,verts=list(bm.verts),dist=.0001);bmesh.ops.dissolve_degenerate(bm,dist=.0001,edges=list(bm.edges));bmesh.ops.recalc_face_normals(bm,faces=list(bm.faces));bm.to_mesh(o.data);bm.free()
# Strip pocket: 135.8 x 50.8, floor 2.4; nominal strip top Z42.4.
# Bay has >=50 mm depth even with the removable lid locating skirt fitted.
body=box('plug_box_tray',(-70.3,0,0),(70.3,107.1,42.4),white)
cut(body,(-67.9,2.4,2.4),(67.9,104.7,44))
# Lid seats on the lower rear rim, flush with the exposed strip top.
cut(body,(-72,53.2,40),(72,109,44))
# Open-ended power-cord notches at both strip ends allow either orientation.
for x0,x1 in ((-72,-67.8),(67.8,72)):
 cut(body,(x0,18.8,8),(x1,36.8,44))
 # Vent openings in the covered bay, short 3 mm bridges only.
 for y in (61,69,77,85,93):cut(body,(x0,y,8),(x1,y+3,22))
# Lift-in rear cable outlet; no threading plugs through enclosed holes.
cut(body,(-16,104.6,28),(16,109,44))
# Low locating stops keep the strip from sliding back into the cable bay.
for x in (-61,53):add(body,(x,53.2,2.3),(x+8,55.2,4.0))
finish(body)
lid=box('plug_box_lid',(-70.3,53.2,40),(70.3,122.7,42.4),orange)
# Hood clears a 15 mm projection for first 25 mm above floor, +0.6 clearance.
add(lid,(-70.3,107.4,25.6),(-67.9,122.7,40.1))
add(lid,(67.9,107.4,25.6),(70.3,122.7,40.1))
add(lid,(-70.3,120.3,25.6),(70.3,122.7,40.1))
# Broad locating skirt, no brittle snap clips. 0.30 mm per-side clearance.
add(lid,(-67.6,55.2,34),(-66.4,104.4,40.1))
add(lid,(66.4,55.2,34),(67.6,104.4,40.1))
add(lid,(-67.6,103.2,34),(67.6,104.4,40.1))
# Rear top outlet, 32 mm wide, also cuts the locating skirt and rear hood.
cut(lid,(-16,96,27.9),(16,124,44))
for x in (-55,-44,-33,-22,-11,0,11,22,33,44,55):cut(lid,(x-1.2,64,39),(x+1.2,86,44))
# Finger lift at front of cover.
bpy.ops.mesh.primitive_cylinder_add(vertices=48,radius=6,depth=6,location=(0,53.2,41));boolean(lid,bpy.context.object)
finish(lid)
parts=[body,lid];report=[];meshes={}
for o in parts:
 bm=bmesh.new();bm.from_mesh(o.data);bad=sum(not e.is_manifold for e in bm.edges);unseen=set(bm.verts);components=0
 while unseen:
  components+=1;stack=[unseen.pop()]
  while stack:
   for e in stack.pop().link_edges:
    for v in e.verts:
     if v in unseen:unseen.remove(v);stack.append(v)
 volume=bm.calc_volume();bm.free();assert bad==0 and components==1 and volume>0,(o.name,bad,components,volume)
 rot=Matrix.Rotation(math.pi,4,'X') if o==lid else Matrix.Identity(4)
 me=o.data;me.calc_loop_triangles();vs=[rot@o.matrix_world@v.co for v in me.vertices];lo=Vector([min(p[i] for p in vs) for i in range(3)]);hi=Vector([max(p[i] for p in vs) for i in range(3)]);vs=[p-lo for p in vs];faces=[tuple(t.vertices) for t in me.loop_triangles];dims=hi-lo
 assert dims.x<250 and dims.y<220 and dims.z<270
 with (ROOT/'exports'/(o.name+'.stl')).open('wb') as f:
  f.write(b'Otto plug box v01 mm print orientation'.ljust(80,b' '));f.write(struct.pack('<I',len(faces)))
  for face in faces:
   a,b,c=[vs[i] for i in face];n=(b-a).cross(c-a).normalized();f.write(struct.pack('<12fH',*n,*a,*b,*c,0))
 meshes[o.name]=(vs,faces)
 report.append(dict(part=o.name,dimensions_mm=[round(v,3) for v in dims],volume_mm3=round(volume,2),nonmanifold_edges=bad,components=components,print_orientation='outer top on bed' if o==lid else 'floor on bed'))
# Check actual assembled interference and strip fit.
def overlap(a,b):
 t=a.copy();t.data=a.data.copy();bpy.context.collection.objects.link(t);c=b.copy();c.data=b.data.copy();bpy.context.collection.objects.link(c);boolean(t,c,'INTERSECT');bm=bmesh.new();bm.from_mesh(t.data);v=abs(bm.calc_volume());bm.free();bpy.data.objects.remove(t,do_unlink=True);return v
ref=box('REFERENCE strip - 135 x 50 x 40, sockets not modeled',(-67.5,2.8,2.4),(67.5,52.8,42.4),grey)
checks={'tray_lid_overlap_mm3':overlap(body,lid),'strip_tray_overlap_mm3':overlap(ref,body),'strip_lid_overlap_mm3':overlap(ref,lid)}
assert all(v<.05 for v in checks.values()),checks  # coplanar contact floating-point tolerance
(ROOT/'design/validation.json').write_text(json.dumps(dict(parts=report,assembly_checks=checks,nominal_strip_mm=[135,50,40],usable_side_bay_depth_mm=50,molding_clearance_mm=[15.6,25.6],outside_assembled_mm=[140.6,122.7,42.4]),indent=2))
# Standalone millimeter 3MF for each part, no printer-specific settings embedded.
for name,(vs,faces) in meshes.items():
 vertices=''.join('<vertex x="%.6f" y="%.6f" z="%.6f"/>'%tuple(v) for v in vs);triangles=''.join('<triangle v1="%d" v2="%d" v3="%d"/>'%f for f in faces)
 model='<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources><object id="1" type="model"><mesh><vertices>'+vertices+'</vertices><triangles>'+triangles+'</triangles></mesh></object></resources><build><item objectid="1"/></build></model>'
 with zipfile.ZipFile(ROOT/'exports'/(name+'.3mf'),'w',zipfile.ZIP_DEFLATED) as z:
  z.writestr('[Content_Types].xml','<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
  z.writestr('_rels/.rels','<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>');z.writestr('3D/3dmodel.model',model)
# Non-printable references.
ref.display_type='WIRE'
trim=box('REFERENCE molding hump - simplified',(-95,107.7,0),(95,155,25),wood)
refs=bpy.data.collections.new('REFERENCE ONLY - DO NOT PRINT');s.collection.children.link(refs)
for o in (ref,trim):
 for c in list(o.users_collection):c.objects.unlink(o)
 refs.objects.link(o)
s.render.engine='CYCLES';s.cycles.samples=32;s.render.resolution_x=1400;s.render.resolution_y=1100;s.render.resolution_percentage=100
s.world.color=(.3,.3,.3)
for p,power,size in [((20,-150,250),450000,180),((-150,60,180),250000,150),((100,230,180),350000,150)]:
 bpy.ops.object.light_add(type='AREA',location=p);l=bpy.context.object;l.data.energy=power;l.data.size=size;l.rotation_euler=(Vector((0,60,15))-l.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.object.camera_add();s.camera=bpy.context.object;s.camera.data.type='ORTHO'
def render(name,pos,target,scale):
 s.camera.location=pos;s.camera.rotation_euler=(Vector(target)-s.camera.location).to_track_quat('-Z','Y').to_euler();s.camera.data.ortho_scale=scale;s.render.filepath=str(ROOT/'previews'/name);bpy.ops.render.render(write_still=True)
trim.hide_render=True
render('assembled.png',(220,-220,260),(0,60,15),225)
lid.location.z+=45
render('exploded.png',(220,-220,280),(0,60,30),240)
lid.location.z-=45;trim.hide_render=False
render('molding_side.png',(270,65,80),(0,70,20),190)
trim.hide_render=True
s.camera.location=(220,-220,260);s.camera.rotation_euler=(Vector((0,60,15))-s.camera.location).to_track_quat('-Z','Y').to_euler();s.camera.data.ortho_scale=225
bpy.ops.wm.save_as_mainfile(filepath=str(ROOT/'Otto_plug_box_v01.blend'))
print(json.dumps(dict(parts=report,checks=checks),indent=2))
