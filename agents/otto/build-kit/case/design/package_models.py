from pathlib import Path
import struct,zipfile,json,xml.etree.ElementTree as ET
ROOT=Path(__file__).resolve().parents[1];ns='http://schemas.microsoft.com/3dmanufacturing/core/2015/02';ET.register_namespace('',ns)
def tag(t):return '{'+ns+'}'+t
placements=json.loads((ROOT/'design/print_metadata.json').read_text());dimensions={x['name']:x['print_dimensions_mm'] for x in json.loads((ROOT/'design/mesh_validation.json').read_text())}
settings=dict(perimeters='4',fill_density='15%',fill_pattern='grid',support_material='1',support_material_buildplate_only='1',support_material_style='snug',support_material_contact_distance='0.25',support_material_interface_layers='1',support_material_interface_spacing='0.5',support_material_spacing='3',support_material_xy_spacing='0.5',support_material_with_sheath='0',support_material_interface_contact_loops='0')
for path in sorted((ROOT/'exports/parts').glob('*.stl')):
 data=path.read_bytes();count=struct.unpack_from('<I',data,80)[0];vertices=[];lookup={};triangles=[]
 for n in range(count):
  vals=struct.unpack_from('<12fH',data,84+50*n);tri=[]
  for i in (3,6,9):
   v=tuple(vals[i:i+3])
   if v not in lookup:lookup[v]=len(vertices);vertices.append(v)
   tri.append(lookup[v])
  triangles.append(tri)
 volumes=[('ModelPart',path.stem,0,len(triangles)-1)]
 for num,pts in enumerate(placements[path.stem]['blockers'],1):
  lo=[min(p[k] for p in pts) for k in range(3)];hi=[max(p[k] for p in pts) for k in range(3)];n=len(vertices);first=len(triangles)
  vertices.extend([(lo[0],lo[1],lo[2]),(hi[0],lo[1],lo[2]),(hi[0],hi[1],lo[2]),(lo[0],hi[1],lo[2]),(lo[0],lo[1],hi[2]),(hi[0],lo[1],hi[2]),(hi[0],hi[1],hi[2]),(lo[0],hi[1],hi[2])])
  triangles.extend([tuple(n+i for i in t) for t in [(0,2,1),(0,3,2),(4,5,6),(4,6,7),(0,1,5),(0,5,4),(1,2,6),(1,6,5),(2,3,7),(2,7,6),(3,0,4),(3,4,7)]])
  volumes.append(('SupportBlocker','Keep sleeve and nut pocket clear '+str(num),first,len(triangles)-1))
 model=ET.Element(tag('model'),{'unit':'millimeter','{http://www.w3.org/XML/1998/namespace}lang':'en-US'});res=ET.SubElement(model,tag('resources'));build=ET.SubElement(model,tag('build'));obj=ET.SubElement(res,tag('object'),{'id':'1','type':'model','name':path.stem});mesh=ET.SubElement(obj,tag('mesh'));vs=ET.SubElement(mesh,tag('vertices'));ts=ET.SubElement(mesh,tag('triangles'))
 for v in vertices:ET.SubElement(vs,tag('vertex'),dict(zip(('x','y','z'),map(str,v))))
 for t in triangles:ET.SubElement(ts,tag('triangle'),dict(zip(('v1','v2','v3'),map(str,t))))
 d=dimensions[path.stem];ET.SubElement(build,tag('item'),{'objectid':'1','transform':f'1 0 0 0 1 0 0 0 1 {(250-d[0])/2-(1 if path.stem in ('frame_TL','frame_BL') else 0)} {(220-d[1])/2} 0'})
 config=ET.Element('config');ob=ET.SubElement(config,'object',{'id':'1','instances_count':'1'});ET.SubElement(ob,'metadata',{'type':'object','key':'name','value':path.stem})
 for k,v in settings.items():ET.SubElement(ob,'metadata',{'type':'object','key':k,'value':v})
 for typ,name,first,last in volumes:
  volume=ET.SubElement(ob,'volume',{'firstid':str(first),'lastid':str(last)})
  for k,v in [('name',name),('volume_type',typ),('matrix','1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1')]:ET.SubElement(volume,'metadata',{'type':'volume','key':k,'value':v})
 with zipfile.ZipFile(ROOT/'exports/plates'/(path.stem+'.3mf'),'w',zipfile.ZIP_DEFLATED) as z:
  z.writestr('[Content_Types].xml','<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>')
  z.writestr('_rels/.rels','<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>')
  z.writestr('3D/3dmodel.model',ET.tostring(model,encoding='utf-8',xml_declaration=True));z.writestr('Metadata/Slic3r_PE_model.config',ET.tostring(config,encoding='utf-8',xml_declaration=True))
 print(path.stem,len(volumes)-1,'support blockers')
(ROOT/'design/object_print_settings.json').write_text(json.dumps(settings,indent=2))
