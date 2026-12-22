/** S13 SQL contract: projection v2 (~110 m public cells) and search_map_publications_v3
 * in isolated PostgreSQL/PGlite. Spatial shims are NOT real PostGIS: the same migration
 * is exercised on PostGIS 3.3 by scripts/staging/probar-mapa-v3.mjs.
 * Since 20261206234000 only service_role executes v3 (and v4), so the contract runs
 * with that role. auth.uid() still comes from the request claim, so the per-viewer
 * checks (blocks, cursor keys) keep covering the body; the real service key carries
 * no viewer. The map the app serves is v5 from the server (20261207010000), with v2
 * and the visitor's session as its fallback. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { cambiosAlEditar, leerEntradaUbicacion } from '../apps/web/lib/geo/escritura-ubicacion';
import { mapCoverageRequestSchema, mapCoverageResultSchema, MAP_AREA } from '../packages/shared/src/validators/publications-map';
const db=new PGlite();
const a="00000000-0000-4000-8000-000000000001",b="00000000-0000-4000-8000-000000000002",c="00000000-0000-4000-8000-000000000003",viewer="00000000-0000-4000-8000-000000000004";
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
// Zona de la captura de Pedro (Tlaxcalancingo / Anáhuac), unos 10 km de lado.
const base={bounds:{west:-98.26,south:19.00,east:-98.16,north:19.08}};
const center={lat:19.04,lng:-98.21};
let passed=0;
type Role='anon'|'authenticated'|'service_role';
async function query(input:unknown,actor:string|null=null,fn='search_map_publications_v3',role:Role=fn==='search_map_publications_v3'?'service_role':actor?'authenticated':'anon'){
 await db.exec(`BEGIN;SET LOCAL ROLE ${role};`);
 try{await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[actor??'']);
 const result=await db.query<{result:any}>(`SELECT ${fn}($1::jsonb) result`,[JSON.stringify(input)]);
 await db.exec('COMMIT');return result.rows[0]!.result;
 }catch(e){await db.exec('ROLLBACK');throw e;}
}
const req=(action:string='overview',q:unknown=base,extra:Record<string,unknown>={})=>({action,query:q,coverage_center:center,...extra});
const code=(e:any)=>e?.code;
async function test(name:string,run:()=>Promise<void>){await run();passed++;console.log('PASS '+name);}
async function main(){
  await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;CREATE SCHEMA auth;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
    CREATE DOMAIN geometry AS point;CREATE DOMAIN geography AS point;
    CREATE FUNCTION ST_X(geometry) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT ($1::point)[0] $$;
    CREATE FUNCTION ST_Y(geometry) RETURNS float8 IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT ($1::point)[1] $$;
    CREATE FUNCTION ST_MakePoint(float8,float8) RETURNS geometry IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT point($1,$2)::public.geometry $$;
    CREATE FUNCTION ST_SetSRID(geometry,int) RETURNS geometry IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT $1 $$;
    CREATE FUNCTION ST_MakeEnvelope(float8,float8,float8,float8,int) RETURNS box IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT box(point($1,$2),point($3,$4)) $$;
    CREATE FUNCTION map_overlaps(geometry,box) RETURNS boolean IMMUTABLE STRICT LANGUAGE sql AS $$ SELECT $1::point <@ $2 $$;
    CREATE OPERATOR && (LEFTARG=geometry,RIGHTARG=box,FUNCTION=map_overlaps);
    CREATE FUNCTION ST_DWithin(geography,geography,float8) RETURNS boolean IMMUTABLE STRICT LANGUAGE sql AS
      $$ SELECT sqrt(power((($1::point)[0]-($2::point)[0])*105000,2)+power((($1::point)[1]-($2::point)[1])*111000,2)) <= $3 $$;
    CREATE FUNCTION dentro_de_cobertura(float8,float8) RETURNS boolean IMMUTABLE LANGUAGE sql AS $$ SELECT $1 BETWEEN 14.5 AND 32.8 AND $2 BETWEEN -118.5 AND -86.5 $$;
    CREATE TABLE profiles(id uuid PRIMARY KEY,nombre text NOT NULL,is_hidden boolean NOT NULL DEFAULT false,
      es_vendedor boolean DEFAULT true,seller_type text DEFAULT 'casual',nombre_negocio text);
    CREATE TABLE categories(id uuid PRIMARY KEY,slug text UNIQUE);
    CREATE TABLE user_blocks(blocker_id uuid,blocked_id uuid);
    CREATE TABLE products_services(id uuid PRIMARY KEY,creador_id uuid REFERENCES profiles(id),titulo text,slug text,descripcion text,precio numeric,
      modo_precio text DEFAULT 'fijo',tipo text DEFAULT 'producto',categoria text DEFAULT 'comida',imagen_principal text,
      created_at timestamptz DEFAULT now(),estatus text DEFAULT 'disponible',is_hidden boolean DEFAULT false,tipo_entrega text DEFAULT 'recoger_local',ubicacion_geo geography,ubicacion text DEFAULT 'PRIVATE ADDRESS');
    CREATE TABLE product_categories(product_id uuid,categoria_id uuid,is_primary boolean);
    GRANT SELECT(id,titulo,creador_id) ON products_services TO anon,authenticated;
    INSERT INTO profiles(id,nombre,es_vendedor,seller_type,nombre_negocio) VALUES
      ('${a}','Ángela',true,'business','Strudel de la Anáhuac'),('${b}','Bruno',true,'casual',NULL),('${c}','Carla',true,'casual',NULL),('${viewer}','Visitante',false,'casual',NULL);
    INSERT INTO categories VALUES('${a}','comida'),('${b}','belleza');
    -- Tres vendedores en la misma manzana (menos de ~60 m entre sí) y uno a ~350 m.
    -- Todos caen en la MISMA celda de 0.01° (-98.21, 19.04) de la proyección v1.
    INSERT INTO products_services(id,creador_id,titulo,slug,descripcion,precio,ubicacion_geo) VALUES
      ('${id(1)}','${a}','Strudel de manzana','strudel','Postre artesanal',60,point(-98.20630,19.04140)),
      ('${id(2)}','${a}','Pan de la casa','pan','',20,point(-98.20610,19.04120)),
      ('${id(3)}','${b}','Uñas acrílicas','unas','',100,point(-98.20590,19.04110)),
      ('${id(4)}','${c}','Clases de guitarra','guitarra','',200,point(-98.20770,19.04380));
    INSERT INTO product_categories VALUES('${id(1)}','${a}',true),('${id(2)}','${a}',true),('${id(3)}','${b}',true),('${id(4)}','${a}',true);`);
  const migration=(name:string)=>readFile(new URL('../supabase/migrations/'+name,import.meta.url),'utf8');
  await db.exec(await migration('20260930220000_mapa_publicaciones_aproximadas.sql'));
  await db.exec(await migration('20261001020000_mapa_cobertura_cache.sql'));
  await db.exec(await migration('20261002063000_guest_map_permissions.sql'));
  // Solo la función de identidad pública; el DO de esa migración reescribe RPC que este harness no tiene.
  const identidad=await migration('20261003213000_identidad_publica_modo_tienda.sql');
  await db.exec(identidad.slice(0,identidad.indexOf('DO $migration$')));
  await db.exec(await migration('20261004202352_guest_map_permissions_after_s02.sql'));
  await db.exec(await migration('20261020150000_mapa_puntos_precisos_v3.sql'));
  // 20261206234000 (applied in production on 2026-12-06): v3 and v4 for service_role
  // only. The same statement runs for v4 right after 20261108210000 creates it.
  await db.exec('REVOKE EXECUTE ON FUNCTION public.search_map_publications_v3(jsonb) FROM PUBLIC, anon, authenticated;');

  await test('v1 projection still stacks the whole block into one 1 km cell; v2 separates the 350 m neighbour',async()=>{
    const old=await query(req('cells',base),viewer,'search_map_publications_v2');
    assert.equal(old.projection_version,1);assert.equal(old.cells.length,1);assert.equal(old.cells[0].count,4);assert.equal(old.cells[0].seller_count,3);
    assert.deepEqual([old.cells[0].x,old.cells[0].y],[-9821,1904]);
    const r=await query(req('cells',base),viewer);
    assert.equal(r.projection_version,2);assert.equal(r.total,4);assert.equal(r.seller_total,3);assert.equal(r.complete,true);
    assert.deepEqual(r.cells.map((x:any)=>[x.x,x.y,x.count,x.seller_count]).sort(),[[-98208,19044,1,1],[-98206,19041,3,2]].sort());
    assert.ok(mapCoverageResultSchema.safeParse(r).success);
  });
  await test('public points carry 3 decimals at most and never the exact point, name or address',async()=>{
    const r=await query(req(),viewer);const text=JSON.stringify(r);
    assert.equal(r.features.reduce((n:number,f:any)=>n+f.count,0),4);
    // A group pin is the average of its public cells; the cells themselves (its bounds) carry at most 3 decimals.
    for(const f of r.features)for(const edge of [f.bounds.west,f.bounds.east,f.bounds.south,f.bounds.north])assert.equal(Math.round(edge*1000)/1000,edge);
    const cells=await query(req('cells',base),viewer);
    for(const cell of cells.cells){assert.ok(Number.isInteger(cell.x)&&Number.isInteger(cell.y));assert.ok(cell.x<-98000&&cell.x>-99000&&cell.y>19000&&cell.y<19100);}
    // Exact coordinates (4-5 decimals) must never appear; the 3-decimal cells may.
    for(const secret of ['-98.2063','-98.2061','-98.2059','-98.2077','19.0414','19.0412','19.0411','19.0438','PRIVATE ADDRESS','Ángela'])assert.ok(!text.includes(secret),secret);
  });
  await test('group details list exactly the members of a thousandth-degree cell and show the public name',async()=>{
    const r=await query(req(),viewer);
    const d=await query(req('listings',{...base,cell_id:'cell:1:-98206:19041'},{revision:r.revision}),viewer);
    assert.equal(d.list_total,3);assert.equal(d.list_seller_total,2);assert.equal(d.listings.length,3);
    assert.ok(d.listings.every((p:any)=>p.cell_id==='cell:1:-98206:19041'));
    assert.ok(d.listings.some((p:any)=>p.vendedor_nombre==='Strudel de la Anáhuac'));
    assert.ok(!JSON.stringify(d).includes('Ángela'),'a business shows its trade name, never the name of the person behind it');
    assert.ok(d.listings.every((p:any)=>!('public_lat' in p)&&!('ubicacion' in p)));
    const single=await query(req('listings',{...base,cell_id:'cell:1:-98208:19044'},{revision:r.revision}),viewer);
    assert.equal(single.list_total,1);assert.equal(single.listings[0].titulo,'Clases de guitarra');
  });
  await test('nearby mode measures from the public point; 50 km coverage and national overview still hold',async()=>{
    await db.exec(`INSERT INTO products_services(id,creador_id,titulo,slug,precio,ubicacion_geo) VALUES('${id(5)}','${b}','Lejos','lejos',10,point(-98.22,19.06))`);
    const near=await query(req('overview',{...base,mode:'nearby',center:{lat:19.0414,lng:-98.2063},radius_meters:1000}),viewer);
    assert.equal(near.total,4);
    const wide=await query(req('overview',{...base,mode:'nearby',center:{lat:19.0414,lng:-98.2063},radius_meters:5000}),viewer);
    assert.equal(wide.total,5);
    await db.exec(`INSERT INTO products_services(id,creador_id,titulo,slug,precio,ubicacion_geo) VALUES('${id(6)}','${b}','Veracruz','veracruz',10,point(-96.13,19.17))`);
    assert.equal((await query(req(),viewer)).total,5);
    const national=await query(req('overview',{bounds:MAP_AREA},{coverage_center:null}),viewer);
    assert.equal(national.total,6);assert.equal(national.features.reduce((n:number,f:any)=>n+f.count,0),6);assert.ok(national.features.length<=300);
    for(const f of national.features){const stride=Number(f.id.split(':')[1]);assert.ok(stride>=1&&stride<=8192&&(stride&(stride-1))===0,f.id);}
    await assert.rejects(()=>query(req('cells',base,{coverage_center:null}),viewer),(e:any)=>code(e)==='22023');
  });
  await test('moving a listing inside its old kilometre changes the v3 revision (v2 could not see it)',async()=>{
    const before3=(await query(req(),viewer)).revision,before2=(await query(req(),viewer,'search_map_publications_v2')).revision;
    await db.exec(`UPDATE products_services SET ubicacion_geo=point(-98.20900,19.03900) WHERE id='${id(2)}'`);
    assert.notEqual((await query(req(),viewer)).revision,before3);
    assert.equal((await query(req(),viewer,'search_map_publications_v2')).revision,before2);
    await assert.rejects(()=>query(req('cells',base,{revision:before3}),viewer),(e:any)=>code(e)==='22023');
    await db.exec(`UPDATE products_services SET ubicacion_geo=point(-98.20610,19.04120) WHERE id='${id(2)}'`);
  });
  await test('cursors and groups from the old units or outside Mexico are rejected with 22023',async()=>{
    for(const request of [req('cells',base,{cell_cursor:{x:-9823,y:1904}}),req('cells',base,{cell_cursor:{x:-98230.5,y:19040}}),
      req('overview',{...base,cell_id:'cell:3:-98206:19041'}),req('overview',{...base,cell_id:'cell:1:-200000:19041'}),req('overview',{...base,cell_id:'cell:1:-98206:40000'}),
      // A v2 group id (hundredths of a degree) is outside Mexico in thousandths: rejected, not an empty list.
      req('listings',{...base,cell_id:'cell:1:-9821:1904'}),req('listings',{...base,cell_id:'cell:8:-1228:238'}),
      req('unknown'),req('cells',base,{revision:123})])
      await assert.rejects(()=>query(request,viewer),(e:any)=>code(e)==='22023');
    // Malformed listing cursors are invalid input (22023), not internal errors (22P02/22007).
    for(const cursor of [{key:'a'.repeat(32),created_at:'ayer',id:id(1)},{key:'a'.repeat(32),created_at:null,id:'no-es-uuid'}])
      await assert.rejects(()=>query(req('listings',{...base,cell_id:'cell:1:-98206:19041',cursor}),viewer),(e:any)=>code(e)==='22023');
    assert.equal(mapCoverageRequestSchema.safeParse(req('cells',base,{cell_cursor:{x:1e25,y:19}})).success,false);
    assert.equal(mapCoverageRequestSchema.safeParse(req('cells',base,{cell_cursor:{x:-98230,y:19040}})).success,true);
    assert.equal(mapCoverageRequestSchema.safeParse(req('overview',{...base,cell_id:'cell:1:-98206:19041'})).success,true);
  });
  await test('the new column is unreadable by clients; only service_role executes v3 while v1/v2 stay open to authenticated; v1/v2/v3 exist exactly once',async()=>{
    for(const role of ['anon','authenticated'])for(const column of ['ubicacion_geo','ubicacion_mapa','ubicacion_publica','ubicacion']){
      const p=await db.query<{ok:boolean}>("SELECT has_column_privilege($1,'products_services',$2,'SELECT') ok",[role,column]);assert.equal(p.rows[0]!.ok,false,`${role}.${column}`);}
    // 42501 for a client, without a session or with one.
    await assert.rejects(()=>query(req(),null,'search_map_publications_v3','anon'),(e:any)=>code(e)==='42501');
    await assert.rejects(()=>query(req(),viewer,'search_map_publications_v3','authenticated'),(e:any)=>code(e)==='42501');
    for(const [role,fn,ok] of [['anon','v3',false],['authenticated','v3',false],['service_role','v3',true],['authenticated','v1',true],['authenticated','v2',true]] as const){
      const p=await db.query<{ok:boolean}>("SELECT has_function_privilege($1,$2,'EXECUTE') ok",[role,`public.search_map_publications_${fn}(jsonb)`]);assert.equal(p.rows[0]!.ok,ok,`${role} EXECUTE ${fn}`);}
    assert.ok((await query(req(),viewer,'search_map_publications_v2')).total>0,'v2 with the session still answers');
    const dup=await db.query<{proname:string;n:number}>("SELECT proname,count(*)::int n FROM pg_proc WHERE proname LIKE 'search_map_publications_v%' GROUP BY 1 ORDER BY 1");
    assert.deepEqual(dup.rows,[{proname:'search_map_publications_v1',n:1},{proname:'search_map_publications_v2',n:1},{proname:'search_map_publications_v3',n:1}]);
    const v1=await db.query<{r:any}>('SELECT search_map_publications_v1($1::jsonb) r',[JSON.stringify(base)]);assert.ok(v1.rows[0]!.r.total>0);
  });
  await test('a seller with two listings at the same public point keeps seller_listing_count; a block sorts into finer cells than its kilometre',async()=>{
    const r=await query(req(),viewer);
    const d=await query(req('listings',{...base,cell_id:'cell:1:-98206:19041'},{revision:r.revision}),viewer);
    const mine=d.listings.filter((p:any)=>p.creador_id===a);assert.equal(mine.length,2);
    assert.ok(mine.every((p:any)=>p.seller_listing_count===2));
  });
  await db.exec(`INSERT INTO products_services(id,creador_id,titulo,slug,precio,ubicacion_geo,created_at)
    SELECT ('10000000-0000-4000-8000-'||lpad(n::text,12,'0'))::uuid,CASE WHEN n%2=0 THEN '${a}'::uuid ELSE '${b}'::uuid END,'Fixture '||n,'fixture-'||n,1,
    point(-98.255+(n%45)*0.001,19.005+(floor(n/45.0)::int%45)*0.001),CASE WHEN n%3=0 THEN NULL ELSE '2026-09-30'::timestamptz END FROM generate_series(10,2034)n`);
  await test('more than 300 thousandth-degree cells paginate completely with the same revision',async()=>{
    const r=await query(req(),viewer);let cursor:any=null;const seen=new Set<string>();let count=0,pages=0;
    do{const p=await query(req('cells',base,{revision:r.revision,cell_cursor:cursor}),viewer);pages++;assert.ok(p.cells.length<=300);
      for(const cell of p.cells){const k=cell.x+':'+cell.y;assert.ok(!seen.has(k));seen.add(k);count+=cell.count;}cursor=p.next_cell_cursor;assert.equal(p.complete,cursor===null);
    }while(cursor);
    assert.ok(pages>1);assert.ok(seen.size>300);assert.equal(count,r.total);assert.equal(r.features.reduce((n:number,f:any)=>n+f.count,0),r.total);assert.ok(r.features.length<=300);
  });
  await test('detail keyset pagination inside a group cannot cross groups or viewers',async()=>{
    const r=await query(req(),viewer);const f=r.features.find((f:any)=>f.count>30);assert.ok(f);
    const found=new Set<string>();let cursor:any=null,first:any;
    do{const p=await query(req('listings',{...base,cell_id:f.id,cursor},{revision:r.revision}),viewer);first??=p;assert.ok(p.listings.length<=30);
      for(const row of p.listings){assert.ok(!found.has(row.id));found.add(row.id);}cursor=p.next_cursor;}while(cursor);
    assert.equal(found.size,f.count);assert.ok(first.next_cursor);
    await assert.rejects(()=>query(req('listings',{...base,cell_id:r.features.find((x:any)=>x.id!==f.id).id,cursor:first.next_cursor},{revision:r.revision}),viewer),(e:any)=>code(e)==='22023');
    await assert.rejects(()=>query(req('listings',{...base,cell_id:f.id,cursor:first.next_cursor},{revision:r.revision}),c),(e:any)=>code(e)==='22023');
  });

  await db.exec(`
    GRANT SELECT ON products_services TO service_role;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$ SELECT current_setting('request.jwt.claim.role', true) $$;
    CREATE FUNCTION ST_AsEWKB(geometry) RETURNS bytea LANGUAGE sql IMMUTABLE STRICT
      AS $$ SELECT convert_to($1::point::text, 'UTF8') $$;
    CREATE FUNCTION ST_GeogFromText(text) RETURNS geography LANGUAGE sql IMMUTABLE STRICT
      AS $$ SELECT replace(substring($1 FROM 'POINT[(]([^)]*)[)]'), ' ', ',')::point::public.geography $$;
    -- Omit only the coarse spatial prefilter. The public envelope still filters the points.
    CREATE FUNCTION ST_Segmentize(box, float8) RETURNS geography LANGUAGE sql IMMUTABLE STRICT
      AS $$ SELECT center($1)::geography $$;
    CREATE FUNCTION map_prefilter(geography, geography) RETURNS boolean LANGUAGE sql IMMUTABLE STRICT
      AS $$ SELECT true $$;
    CREATE OPERATOR && (LEFTARG=geography, RIGHTARG=geography, FUNCTION=map_prefilter);
  `);
  // PGlite uses a domain over point in place of PostGIS, so it has no geometry typmod.
  const exactMigration = await migration('20261108210000_ubicacion_exacta_por_publicacion.sql');
  await db.exec(exactMigration.replace('ubicacion_exacta public.geometry(Point, 4326)', 'ubicacion_exacta public.geometry'));
  // 20261206234000, the v4 half (see the v3 revoke above).
  await db.exec('REVOKE EXECUTE ON FUNCTION public.search_map_publications_v4(jsonb) FROM PUBLIC, anon, authenticated;');
  await db.exec(await migration('20261207010000_mapa_v5_desde_el_servidor.sql'));
  await db.exec(await migration('20261208200000_mapa_exacta_solo_locales_revisados.sql'));

  await test('only service_role executes v4 (20261206234000): anon and authenticated get 42501', async () => {
    // v4 is SECURITY DEFINER: with EXECUTE, a client would run it with the owner's rights.
    const denied = (e: any) => code(e) === '42501' && /search_map_publications_v4/.test(e.message);
    await assert.rejects(() => query(req(), null, 'search_map_publications_v4', 'anon'), denied);
    await assert.rejects(() => query(req(), viewer, 'search_map_publications_v4', 'authenticated'), denied);
    for (const [role, ok] of [['anon', false], ['authenticated', false], ['service_role', true]] as const) {
      const { rows } = await db.query<{ ok: boolean }>(
        "SELECT has_function_privilege($1,'public.search_map_publications_v4(jsonb)','EXECUTE') ok", [role]);
      assert.equal(rows[0]!.ok, ok, `${role} EXECUTE v4`);
    }
  });

  const writeAsClient = async (role: 'authenticated' | 'service_role', sql: string, args: unknown[] = []) => {
    await db.exec(`BEGIN; SET LOCAL ROLE ${role};`);
    try {
      await db.query("SELECT set_config('request.jwt.claim.sub',$1,true),set_config('request.jwt.claim.role',$2,true)", [a, role]);
      await db.query(sql, args);
      await db.exec('COMMIT');
    } catch (error) { await db.exec('ROLLBACK'); throw error; }
  };
  await db.exec(`GRANT UPDATE(ubicacion_geo,ubicacion_precision,titulo,tipo_entrega,creador_id),
    INSERT(id,creador_id,titulo,ubicacion_geo,ubicacion_precision) ON products_services TO authenticated,service_role;
    GRANT SELECT(id) ON products_services TO service_role;
    GRANT SELECT(id),UPDATE(seller_type,es_vendedor,is_hidden) ON profiles TO authenticated;`);

  await test('pilot SQL rejects client exact inserts/updates and administrative approval of a casual seller', async () => {
    for (const role of ['authenticated', 'service_role'] as const) {
      await assert.rejects(() => writeAsClient(role,
        `UPDATE products_services SET ubicacion_precision='exacta' WHERE id=$1`, [id(1)]), e => code(e) === '42501');
      await assert.rejects(() => writeAsClient(role,
        `INSERT INTO products_services(id,creador_id,titulo,ubicacion_geo,ubicacion_precision)
         VALUES($1,$2,'No aprobado',point(-98.2,19.04),'exacta')`, [id(2050), a]), e => code(e) === '42501');
    }
    await assert.rejects(() => db.query(`UPDATE products_services SET ubicacion_precision='exacta' WHERE id=$1`, [id(3)]), e => code(e) === '42501');
    await assert.rejects(() => db.query(`INSERT INTO products_services(id,creador_id,ubicacion_geo,ubicacion_precision)
      VALUES($1,$2,point(-98.2,19.04),'exacta')`, [id(2051), a]), e => code(e) === '42501');
    await db.exec('BEGIN');
    try {
      await db.query("SELECT set_config('request.jwt.claims',$1,true)", [JSON.stringify({ role: 'authenticated', sub: a })]);
      await assert.rejects(() => db.query(`UPDATE products_services SET ubicacion_precision='exacta' WHERE id=$1`, [id(1)]), e => code(e) === '42501');
    } finally { await db.exec('ROLLBACK'); }
  });

  await test('pilot SQL preserves reviewed exact points for clients, rejects movement and permits revocation', async () => {
    await db.query(`UPDATE products_services SET ubicacion_precision='exacta' WHERE id=$1`, [id(1)]);
    await writeAsClient('authenticated', `UPDATE products_services SET titulo=titulo,ubicacion_precision='exacta' WHERE id=$1`, [id(1)]);
    await assert.rejects(() => writeAsClient('authenticated',
      `UPDATE products_services SET ubicacion_geo=point(-98.21,19.05) WHERE id=$1`, [id(1)]), e => code(e) === '42501');
    const { rows } = await db.query<{ precision: string }>(`SELECT ubicacion_precision AS precision FROM products_services WHERE id=$1`, [id(1)]);
    assert.equal(rows[0]!.precision, 'exacta');
    await writeAsClient('authenticated', `UPDATE products_services SET ubicacion_precision='aproximada' WHERE id=$1`, [id(1)]);
    const { rows: revoked } = await db.query<{ precision: string; sin_punto: boolean }>(
      `SELECT ubicacion_precision AS precision,ubicacion_exacta IS NULL AS sin_punto FROM products_services WHERE id=$1`, [id(1)]);
    assert.deepEqual(revoked, [{ precision: 'aproximada', sin_punto: true }]);
    // La reversion estructural se prueba dentro de una transaccion y se deshace.
    await db.exec(`BEGIN; DROP TRIGGER revocar_exactas_al_perder_local ON profiles;
      DROP FUNCTION public.revocar_exactas_de_perfil_no_elegible();
      DROP TRIGGER zy_exacta_solo_local_revisado ON products_services;
      DROP FUNCTION public.restringir_exacta_a_local_revisado();`);
    const { rows: rollback } = await db.query<{ ausente: boolean }>(
      `SELECT to_regprocedure('public.restringir_exacta_a_local_revisado()') IS NULL AS ausente`);
    assert.equal(rollback[0]!.ausente, true);
    await db.exec('ROLLBACK');
    const { rows: restored } = await db.query<{ presente: boolean }>(
      `SELECT to_regprocedure('public.restringir_exacta_a_local_revisado()') IS NOT NULL AS presente`);
    assert.equal(restored[0]!.presente, true);
  });

  await test('v5 moves only the selected listing to the public storefront and keeps nearby private pins approximate', async () => {
    const storefront = { lng: -98.23972, lat: 19.07424 };
    const previous = { lng: -98.23985, lat: 19.07416 };
    const neighbor = { lng: -98.24006, lat: 19.0744 };
    const zone = { bounds: { west: -98.25, south: 19.06, east: -98.23, north: 19.09 } };
    await db.query(`INSERT INTO products_services(id,creador_id,titulo,slug,precio,ubicacion_geo) VALUES
      ($1,$2,'Local de prueba','local-prueba',1,point($3,$4)),
      ($5,$6,'Vendedor de prueba','vendedor-prueba',1,point($7,$8))`,
    [id(2040), a, previous.lng, previous.lat, id(2041), b, neighbor.lng, neighbor.lat]);

    const readPublic = async (decimals: number, request = req('cells', zone, { rejilla: decimals })) => {
      const { rows: [row] } = await db.query<{ mapa: unknown; ficha: { lat: number; lng: number; precision: string } }>(`
        WITH actor AS MATERIALIZED (SELECT set_config('request.jwt.claim.role','service_role',true))
        SELECT public.search_map_publications_v5($1::jsonb,$2) AS mapa,
          public.ubicacion_publica_de_publicacion($3,$4) AS ficha FROM actor`,
      [JSON.stringify(request), viewer, id(2040), decimals]);
      return { mapa: mapCoverageResultSchema.parse(row!.mapa), ficha: row!.ficha };
    };

    const edit = (punto: { lat: number; lng: number }, precision: 'exacta' | 'aproximada', confirmada = false) => {
      const form = new FormData();
      form.set('ubicacion_accion', 'fijar');
      form.set('ubicacion_precision', precision);
      form.set('ubicacion_lat', String(punto.lat));
      form.set('ubicacion_lng', String(punto.lng));
      if (confirmada) form.set('confirmar_ubicacion_exacta', '1');
      const entrada = leerEntradaUbicacion(form);
      assert.ok(entrada.ok);
      return cambiosAlEditar(entrada.valor, null);
    };
    const saveEdit = async (cambio: ReturnType<typeof edit>) => {
      assert.ok(cambio.ok);
      await db.query(`UPDATE products_services SET ubicacion_geo=ST_GeogFromText($1), ubicacion_precision=$2 WHERE id=$3`,
        [cambio.valor.ubicacion_geo, cambio.valor.ubicacion_precision, id(2040)]);
    };

    const before = await readPublic(2);
    assert.equal(edit(storefront, 'exacta').ok, false);
    assert.equal(edit(storefront, 'exacta', true).ok, false);
    // Simula solo la revision individual desde postgres, no una escritura de usuario.
    await db.query(`UPDATE products_services SET ubicacion_geo=point($1,$2),ubicacion_precision='exacta' WHERE id=$3`,
      [storefront.lng, storefront.lat, id(2040)]);
    const after = await readPublic(2);
    assert.equal(before.ficha.precision, 'aproximada');
    assert.deepEqual([after.ficha.precision, after.ficha.lat, after.ficha.lng], ['exacta', storefront.lat, storefront.lng]);
    const storefrontCell = after.mapa.cells.find((cell) => cell.x === -98240 && cell.y === 19074);
    assert.deepEqual(storefrontCell?.punto, storefront);
    assert.equal(storefrontCell?.count, 1);
    assert.equal(after.mapa.total, before.mapa.total);
    assert.deepEqual(after.mapa.cells.find((cell) => cell.x === -98240 && cell.y === 19070),
      { x: -98240, y: 19070, count: 1, seller_count: 1 });
    assert.ok(!JSON.stringify(after.mapa).includes(String(neighbor.lat)));
    assert.ok(!JSON.stringify(after.mapa).includes(String(previous.lat)));
    const selected = await readPublic(2, req('listings', { ...zone, cell_id: 'cell:1:-98240:19074' },
      { rejilla: 2, revision: after.mapa.revision }));
    assert.deepEqual(selected.mapa.listings.map((item) => item.slug), ['local-prueba']);

    const finer = await readPublic(3);
    const sharedCell = finer.mapa.cells.find((cell) => cell.x === -98240 && cell.y === 19074);
    assert.equal(sharedCell?.count, 2);
    assert.equal(sharedCell?.punto, undefined);
    await saveEdit(edit(storefront, 'aproximada'));
    const revoked = await readPublic(2);
    assert.equal(revoked.mapa.cells.some((cell) => cell.punto), false);
    assert.deepEqual([revoked.ficha.precision, revoked.ficha.lat, revoked.ficha.lng], ['aproximada', 19.07, -98.24]);
    assert.notEqual(revoked.mapa.revision, after.mapa.revision);

    await saveEdit(edit(previous, 'aproximada'));
    const reverted = await readPublic(2);
    assert.deepEqual(reverted.mapa.cells, before.mapa.cells);
    assert.deepEqual([reverted.ficha.precision, reverted.ficha.lat, reverted.ficha.lng],
      [before.ficha.precision, before.ficha.lat, before.ficha.lng]);
  });

  await test('losing delivery, creator or profile eligibility revokes exact points and their public representations', async () => {
    await db.exec(`INSERT INTO products_services(id,creador_id,titulo,ubicacion_geo) VALUES
      ('${id(2060)}','${a}','Modalidad',point(-98.23972,19.07424)),
      ('${id(2061)}','${a}','Titular',point(-98.23972,19.07524)),
      ('${id(2062)}','${a}','Perfil',point(-98.23972,19.07624));
      BEGIN; SELECT id FROM profiles WHERE id='${a}' FOR SHARE;
      UPDATE products_services SET ubicacion_precision='exacta' WHERE id IN ('${id(2060)}','${id(2061)}','${id(2062)}'); COMMIT;`);
    const publicState = async (product: string) => {
      const { rows } = await db.query<{ ficha: { precision: string; revision: number }; mapa: unknown; sin_punto: boolean }>(`
        WITH actor AS MATERIALIZED (SELECT set_config('request.jwt.claim.role','service_role',true))
        SELECT public.ubicacion_publica_de_publicacion($1,2) AS ficha,
          public.search_map_publications_v5($2::jsonb,$3) AS mapa,
          (SELECT ubicacion_exacta IS NULL FROM products_services WHERE id=$1) AS sin_punto FROM actor`,
        [product, JSON.stringify(req('cells',base,{rejilla:2})),viewer]);
      return rows[0]!;
    };
    const initial = await publicState(id(2060));
    await writeAsClient('authenticated', `UPDATE products_services SET titulo='Nuevo titulo' WHERE id=$1`, [id(2060)]);
    assert.deepEqual((await publicState(id(2060))).ficha, initial.ficha);
    await writeAsClient('authenticated', `UPDATE products_services SET tipo_entrega='punto_encuentro' WHERE id=$1`, [id(2060)]);
    await writeAsClient('authenticated', `UPDATE products_services SET creador_id=$1 WHERE id=$2`, [b,id(2061)]);
    // El rol cliente no puede leer precision/ubicacion_exacta; la revocacion de
    // perfil debe funcionar por el trigger DEFINER sin ampliar esos permisos.
    await writeAsClient('authenticated', `UPDATE profiles SET seller_type='casual',es_vendedor=false WHERE id=$1`, [a]);
    for (const product of [id(2060),id(2061),id(2062)]) {
      const after = await publicState(product);
      assert.equal(after.sin_punto, true);
      assert.equal(after.ficha.precision, 'aproximada');
      assert.equal(after.ficha.revision, initial.ficha.revision + 1);
      assert.equal(mapCoverageResultSchema.parse(after.mapa).cells.some(cell => cell.punto), false);
    }
  });

  await test('v5 rollback removes its function and migration record while preserving the other versions', async () => {
    await db.exec(`CREATE SCHEMA supabase_migrations;
      CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY, name text);
      INSERT INTO supabase_migrations.schema_migrations VALUES
        ('20261108210000', 'ubicacion_exacta_por_publicacion'),
        ('20261207010000', 'mapa_v5_desde_el_servidor');`);
    await db.exec(await readFile(new URL('../docs/rollback/20261207010000_mapa_v5_desde_el_servidor_rollback.sql', import.meta.url), 'utf8'));
    const { rows } = await db.query(`SELECT to_regprocedure('public.search_map_publications_v5(jsonb,uuid)') IS NULL AS v5_ausente,
      to_regprocedure('public.search_map_publications_v4(jsonb)') IS NOT NULL AS v4_presente,
      (SELECT array_agg(version ORDER BY version) FROM supabase_migrations.schema_migrations) AS historial`);
    assert.deepEqual(rows, [{ v5_ausente: true, v4_presente: true, historial: ['20261108210000'] }]);
  });
  await db.close();console.log(`S13 SQL: ${passed}/${passed} PASS (PGlite con sustitutos de PostGIS)`);
}
main().catch(async e=>{console.error(e);await db.close();process.exitCode=1;});
