import { z } from 'zod';
import { MAP_AREA } from '@vicino/shared';
import { regionMapSnapshot } from '@/lib/geo/region-map-snapshot';
import { frenoEnMemoria } from '@/lib/freno-en-memoria';
import { enforce, getClientIp, readHeavyRateLimit } from '@/lib/rate-limit';
import { reportarError } from '@/lib/observability/reportar';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const quota=frenoEnMemoria({tope:15,ventanaMs:60_000});
const schema=z.object({center:z.object({lat:z.number().finite().min(MAP_AREA.south).max(MAP_AREA.north),lng:z.number().finite().min(MAP_AREA.west).max(MAP_AREA.east)}).strict().nullable(),theme:z.enum(['light','dark'])}).strict();
const headers={'Cache-Control':'private, no-store',Vary:'Cookie','X-Content-Type-Options':'nosniff'};
// Solo a quien lo dice con todas sus letras: una pestaña abierta de antes y el mapa de un evento mandan `*/*` y esperan PNG.
const aceptaWebp=(request:Request)=>/\bimage\/webp\b/.test(request.headers.get('accept')??'');
const CONVERSION_MAX_MS=1_000;
/** El mapa de Apple en WebP: pesa menos de la quinta parte. null si convertirlo falla, se tarda o no lo aligera, y entonces sale el PNG. */
async function mapaLigero(png:ArrayBuffer):Promise<Uint8Array<ArrayBuffer>|null>{
  let reloj:ReturnType<typeof setTimeout>|undefined;
  try{
    const tarde=new Promise<never>((_,fallar)=>{reloj=setTimeout(()=>fallar(new Error('Map conversion timed out')),CONVERSION_MAX_MS);});
    // sharp se carga aqui para que, si no arranca, tambien salga el PNG. Su propio tope suelta el procesador.
    const convertir=import('sharp').then(({default:sharp})=>sharp(Buffer.from(png),{limitInputPixels:1280*720}).timeout({seconds:CONVERSION_MAX_MS/1000}).webp({quality:80}).toBuffer());
    const ligero=await Promise.race([convertir,tarde]);
    return ligero.length<png.byteLength?new Uint8Array(ligero):null;
  }catch(error){
    reportarError(error,{level:'warning',tags:{surface:'map_preview',step:'webp'}});
    return null;
  }finally{clearTimeout(reloj);}
}
export async function POST(request:Request){
  const ip=getClientIp(request.headers);
  if(!quota.permitir(`preview:${ip}`)||!(await enforce(readHeavyRateLimit,`preview:${ip}`)).ok)return Response.json({error:'Espera antes de cambiar el mapa.'},{status:429,headers:{...headers,'Retry-After':'60'}});
  try{
    const reader=request.body?.getReader();if(!reader)return Response.json({error:'Consulta inválida.'},{status:400,headers});
    let body='';const decoder=new TextDecoder();let size=0;
    while(true){const c=await reader.read();if(c.done)break;size+=c.value.length;if(size>1024){await reader.cancel();return Response.json({error:'Consulta demasiado grande.'},{status:413,headers});}body+=decoder.decode(c.value,{stream:true});}
    body+=decoder.decode();
    let input:unknown;
    try{input=JSON.parse(body);}catch{return Response.json({error:'Consulta inválida.'},{status:400,headers});}
    const parsed=schema.safeParse(input);
    if(!parsed.success)return Response.json({error:'Elige una ubicación en México.'},{status:400,headers});
    const png=await regionMapSnapshot(parsed.data.center,parsed.data.theme==='dark',request.signal);
    const ligero=aceptaWebp(request)?await mapaLigero(png):null;
    return new Response(ligero??png,{headers:{...headers,'Content-Type':ligero?'image/webp':'image/png'}});
  }catch{return Response.json({error:'No pudimos cargar el preview.'},{status:503,headers});}
}
