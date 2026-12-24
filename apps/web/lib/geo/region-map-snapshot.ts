import 'server-only';
import { sign } from 'node:crypto';
import { DEFAULT_MAP_CENTER } from './publication-map';
/** Credentials and the signed provider URL never leave this server. */
export async function regionMapSnapshot(center:{lat:number;lng:number}|null,dark:boolean,signal?:AbortSignal):Promise<ArrayBuffer>{
  const teamId=process.env.APPLE_MAPKIT_TEAM_ID,keyId=process.env.APPLE_MAPKIT_KEY_ID,raw=process.env.APPLE_MAPKIT_PRIVATE_KEY;
  if(!teamId||!keyId||!raw)throw new Error('Map unavailable');
  let key=raw.trim().replace(/\\n/g,'\n');
  if(!key.includes('-----BEGIN PRIVATE KEY-----'))key=`-----BEGIN PRIVATE KEY-----\n${key}\n-----END PRIVATE KEY-----`;
  // Sin ubicacion: Puebla y sus alrededores, lo mismo que abre /mapa. Con todo el pais entraba el Golfo, y Apple
  // rotula segun desde donde se pide: nuestro servidor no esta en Mexico.
  const {lat,lng}=center??DEFAULT_MAP_CENTER;
  const query=new URLSearchParams({center:`${lat},${lng}`,size:'640x360',scale:'2',spn:center?'0.06,0.11':'0.45,0.8',lang:'es-MX',poi:'0',colorScheme:dark?'dark':'light',teamId,keyId});
  const path=`/api/v1/snapshot?${query}`;
  const signature=sign('SHA256',Buffer.from(path),{key,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const response=await fetch(`https://snapshot.apple-mapkit.com${path}&signature=${signature}`,{cache:'no-store',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(10_000)]):AbortSignal.timeout(10_000)});
  if(!response.ok||!response.headers.get('content-type')?.startsWith('image/png'))throw new Error('Map unavailable');
  const reader=response.body?.getReader();if(!reader)throw new Error('Map unavailable');
  const chunks:Uint8Array[]=[];let length=0;
  while(true){const chunk=await reader.read();if(chunk.done)break;length+=chunk.value.length;if(length>2*1024*1024){await reader.cancel();throw new Error('Map unavailable');}chunks.push(chunk.value);}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes.buffer;
}
