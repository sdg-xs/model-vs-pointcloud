export interface SupportMesh {
  positions: Float64Array;
  indices: Uint32Array;
  triangleElements: Uint32Array;
}
export interface SurfaceSupport {
  /** Nine project-metre coordinates per patch; original geometry remains untouched. */
  positions: Float64Array;
  distancesMm: Float64Array;
  elementIndices: Uint32Array;
  spacingM: number;
  sampleCount: number;
}
type Point = [number,number,number];
interface Node { point:number; axis:number; left?:Node; right?:Node }
export function buildSurfaceSupport(mesh: SupportMesh, scan: Float64Array,
  {spacingM=.3,maxPatches=500000}: {spacingM?:number;maxPatches?:number} = {}): SurfaceSupport {
  if (!Number.isFinite(spacingM) || spacingM<=0) throw Error('Surface spacing must be positive and finite');
  if (!Number.isSafeInteger(maxPatches) || maxPatches<1 || maxPatches>500000) throw Error('Surface patch limit must be between 1 and 500000');
  if (!scan.length || scan.length%3 || !scan.every(Number.isFinite)) throw Error('Compared scan sample must contain finite XYZ points');
  if (!mesh.positions.length || mesh.positions.length%3 || !mesh.positions.every(Number.isFinite)) throw Error('Model positions must contain finite XYZ values');
  if (!mesh.indices.length || mesh.indices.length%3 || mesh.triangleElements.length!==mesh.indices.length/3) throw Error('Invalid triangle index layout');
  if (mesh.indices.some(i=>i>=mesh.positions.length/3)) throw Error('Triangle index is outside model positions');
  // Exact nearest-point queries over the compared run sample, independent of scan previews.
  const build = (ids:number[],depth:number):Node|undefined => {
    if (!ids.length)return;
    const axis=depth%3;
    ids.sort((a,b)=>scan[a*3+axis]-scan[b*3+axis] || a-b);
    const mid=ids.length>>1;
    return {point:ids[mid],axis,left:build(ids.slice(0,mid),depth+1),right:build(ids.slice(mid+1),depth+1)};
  };
  const root=build(Array.from({length:scan.length/3},(_,i)=>i),0);
  const nearest=(point:Point):number=>{
    let best=Infinity;
    const visit=(node?:Node)=>{
      if(!node)return;
      const index=node.point*3;
      const d=(point[0]-scan[index])**2+(point[1]-scan[index+1])**2+(point[2]-scan[index+2])**2;
      if(d<best)best=d;
      const delta=point[node.axis]-scan[index+node.axis];
      visit(delta<=0?node.left:node.right);
      if(delta*delta<=best)visit(delta<=0?node.right:node.left);
    };
    visit(root);return Math.sqrt(best)*1000;
  };
  const positions:number[]=[],distances:number[]=[],elements:number[]=[];
  const length2=(a:Point,b:Point)=>a.reduce((sum,v,i)=>sum+(v-b[i])**2,0);
  const max2=spacingM*spacingM;
  for(let i=0;i<mesh.indices.length;i+=3) {
    const point=(j:number)=>Array.from(mesh.positions.subarray(mesh.indices[j]*3,mesh.indices[j]*3+3)) as Point;
    const stack:[Point,Point,Point][]=[[point(i),point(i+1),point(i+2)]];
    while(stack.length) {
      if(distances.length+stack.length>maxPatches)throw Error('Surface patch limit exceeded; increase surface spacing');
      const triangle=stack.pop()!;
      const edges=[length2(triangle[0],triangle[1]),length2(triangle[1],triangle[2]),length2(triangle[2],triangle[0])];
      const longest=Math.max(...edges);
      if(longest>max2*(1+1e-12)) {
        const edge=edges.indexOf(longest),a=triangle[edge],b=triangle[(edge+1)%3],c=triangle[(edge+2)%3];
        const middle=a.map((v,k)=>v+(b[k]-v)/2) as Point;
        if(length2(a,middle)===0 || length2(b,middle)===0)throw Error('Surface spacing is below coordinate precision');
        stack.push([a,middle,c],[middle,b,c]);
      } else {
        if(distances.length>=maxPatches)throw Error('Surface patch limit exceeded; increase surface spacing');
        const [a,b,c]=triangle;
        // Subtract the local anchor before averaging to preserve shifted-coordinate precision.
        const centre=a.map((v,k)=>v+((b[k]-v)+(c[k]-v))/3) as Point;
        positions.push(...a,...b,...c);distances.push(nearest(centre));elements.push(mesh.triangleElements[i/3]);
      }
    }
  }
  return {positions:new Float64Array(positions),distancesMm:new Float64Array(distances),elementIndices:new Uint32Array(elements),spacingM,sampleCount:scan.length/3};
}
