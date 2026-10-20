import ifcopenshell, ifcopenshell.api, ifcopenshell.guid, json
import numpy as np
import math
f=ifcopenshell.api.run('project.create_file',version='IFC4')
p=ifcopenshell.api.run('root.create_entity',f,ifc_class='IfcProject',name='Coordinate proof')
unit=ifcopenshell.api.run('unit.add_si_unit',f,unit_type='LENGTHUNIT',prefix='MILLI')
ifcopenshell.api.run('unit.assign_unit',f,units=[unit])
context=ifcopenshell.api.run('context.add_context',f,context_type='Model')
body=ifcopenshell.api.run('context.add_context',f,context_type='Model',context_identifier='Body',target_view='MODEL_VIEW',parent=context)
rep=ifcopenshell.api.run('geometry.add_wall_representation',f,context=body,length=20,height=3,thickness=.2)
expected=[]
for i,cls in enumerate(['IfcWall','IfcSlab','IfcColumn','IfcBeam','IfcBuildingElementProxy']):
 e=ifcopenshell.api.run('root.create_entity',f,ifc_class=cls,name='Proof '+cls)
 e.GlobalId=ifcopenshell.guid.compress(f'{i+1:032x}')
 ifcopenshell.api.run('geometry.assign_representation',f,product=e,representation=rep)
 angle=math.radians(37);c=math.cos(angle);sn=math.sin(angle)
 m=np.eye(4);m[:3,:3]=[[c,-sn,0],[sn,c,0],[0,0,1]];m[:3,3]=[1000000+i*4,2000000,30]
 ifcopenshell.api.run('geometry.edit_object_placement',f,product=e,matrix=m,is_si=True)
 expected.append(dict(guid=e.GlobalId,type=cls.upper(),min=[1000000+i*4-.2*sn,2000000,30],max=[1000000+i*4+20*c,2000000+20*sn+.2*c,33]))
# An unrelated property unit must not override the project unit assignment.
f.create_entity('IfcSIUnit',UnitType='LENGTHUNIT',Name='METRE')
f.write('tests/fixtures/placed-mm.ifc')
open('tests/fixtures/placed-mm.expected.json','w').write(json.dumps(expected,indent=2))
