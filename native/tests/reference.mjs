// Regenerate using the original editor. The native executable never loads JS.
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { defaultLab, characterModes, displays } from '../../src/editor/lab.ts'
import { neutralAdjustments } from '../../src/editor/parameters.ts'
import { methods, palettes } from '../../src/editor/dithering.ts'
import { identity } from '../../src/editor/geometry.ts'
import { applyLab } from '../../src/render/lab.ts'
import { compileAdjustments } from '../../src/render/adjustments.ts'
import { createDetail } from '../../src/render/detail.ts'
import { projectFrame } from '../../src/render/project.ts'
import { createDither } from '../../src/render/dither.ts'
import { createLocal, localSampler } from '../../src/render/local.ts'
globalThis.ImageData = class {
  constructor(width, height) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
const hashes = {}
function check(name, run) {
  const img = new ImageData(137, 83)
  for (let i = 0; i < img.data.length; i += 4) {
    const x = i / 4 % img.width, y = Math.floor(i / 4 / img.width)
    img.data.set([(x*17+y*3)%256,(x+7*y)%256,(x*9+y*21)%256,x%13===0?0:y%7===0?115:255], i)
  }
  hashes[name] = createHash('sha256').update((run(img) ?? img).data).digest('hex')
}
for (const character of Object.keys(characterModes)) check(character, img =>
  applyLab(img, {...defaultLab, character, characterSize:16}))
for (const display of Object.keys(displays)) check(display,img =>
  applyLab(img, {...defaultLab, display, persistence:39}))
for (const method of Object.keys(methods)) for (const palette of Object.keys(palettes))
  check(method+palette, img => createDither({enabled:true,method,palette,pixelSize:3,intensity:76},1).apply(img))
check('algorithm',img=>applyLab(img,{...defaultLab,sorting:true,sortKey:'hue',sortThreshold:21,
  quantization:'automatic',datamosh:true,permutation:true}))
check('projection',img=>projectFrame(img,{...identity,turns:1,straighten:12.5,horizontal:15,vertical:-18}))
check('tone',img=>compileAdjustments({...neutralAdjustments, exposure:0.72, brilliance:24, saturation:-17,
  contrast:33, warmth:40, highlights:12, vibrance:40, tint:-6, shadows:-32, whites:9, blacks:2})(img.data,img.data))
for (const name of ['sharpness','clarity','noiseReduction','vignette','grain','blur','halation','bloom','chromaticAberration']) {
  check(name,img=>{
    const out=new ImageData(img.width,img.height), area={x:0,y:0,width:img.width,height:img.height}
    createDetail({...neutralAdjustments,[name]:69},area,1).apply(img,out,area,area)
    return out
  })
}
const stroke = {points:[{x:24,y:12},{x:58,y:36},{x:92,y:52}],diameter:19,feather:57}
const area = {center:{x:52,y:37},radiusX:28,radiusY:25,feather:57}
const local = [
  {tool:'brush',strokes:[stroke],exposure:1.15},
  {tool:'selective',area,exposure:-0.35,saturation:34,blur:44},
  {tool:'healing',stroke,donor:{x:45,y:18}},
  {tool:'redEye',area,strength:88},
  {tool:'multi',strokes:[stroke,{points:[{x:54,y:34}],diameter:31,feather:15}],exposure:1.15}
]
for (const edit of local) check(edit.tool,img=>{
  const region={x:0,y:0,width:img.width,height:img.height}
  const original={...img,data:img.data.slice()}
  createLocal([{...edit,tool:edit.tool==='multi'?'brush':edit.tool}],img,img,identity,1)
    .apply(img,region,region,localSampler(original,img))
})
writeFileSync(new URL('./reference.json',import.meta.url),JSON.stringify(hashes,null,2)+'\n')
