/** Isolated real PostgreSQL roles/RLS via PGlite. No credentials or remote DB.
 * A single PGlite connection cannot prove simultaneous-session advisory locking.
 */
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { revisarCaptura } from './lib/captura-de-metricas.mjs';
process.on('uncaughtException',error=>{console.error(JSON.stringify({message:error.message,code:error.code,where:error.where,detail:error.detail}));process.exit(1);});
const db=new PGlite(); let tests=0; let contract;
// Everything run before the first test, as one script: test-metricas-dos-conexiones.mjs builds the same base on a real server.
const base=[];
if(process.argv.includes('--base-output'))for(const name of ['exec','query']){
 const run=db[name].bind(db);
 db[name]=(sql,params=[])=>{base.push(sql.replace(/\$(\d+)/g,(all,n)=>n<=params.length?`'${params[n-1]}'`:all));return run(sql,name==='query'?params:undefined);};
}
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const seller=id(1),other=id(2),buyer=id(3),admin=id(4),moderator=id(5),internal=id(6),pub=id(101),pub2=id(102),chat=id(201);
async function scalar(sql,params=[]){return Object.values((await db.query(sql,params)).rows[0]??{})[0];}
async function role(actor,sql,params=[],pgRole='authenticated',aal='aal2'){
  await db.exec(`BEGIN; SET LOCAL ROLE ${pgRole};`);
  try{await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[actor??'']);await db.query("SELECT set_config('request.jwt.claims',$1,true)",[JSON.stringify({aal})]);const r=await scalar(sql,params);await db.exec('COMMIT');return r;}
  catch(e){await db.exec('ROLLBACK');throw e;}
}
async function test(name,fn){await fn();tests++;console.log(`PASS ${name}`);}
const readMigration=name=>readFile(new URL(`../supabase/migrations/${name}`,import.meta.url),'utf8');
const migration=await readMigration('20261202120000_metricas_comportamiento_privadas.sql');
await db.exec(`CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;
 CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$SELECT coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb$$;
 GRANT USAGE ON SCHEMA auth TO anon,authenticated; GRANT EXECUTE ON FUNCTION auth.uid() TO anon,authenticated;
 CREATE TABLE auth.users(id uuid PRIMARY KEY,created_at timestamptz NOT NULL DEFAULT now(),email_confirmed_at timestamptz,phone_confirmed_at timestamptz,is_anonymous boolean NOT NULL DEFAULT false);
 CREATE TABLE public.profiles(id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE,nombre text,created_at timestamptz DEFAULT now(),is_hidden boolean NOT NULL DEFAULT false,es_vendedor boolean NOT NULL DEFAULT false);
 CREATE TABLE public.user_roles(user_id uuid REFERENCES auth.users ON DELETE CASCADE,role text);
 CREATE TABLE public.user_blocks(blocker_id uuid,blocked_id uuid);
 CREATE TABLE public.cuentas_internas(user_id uuid PRIMARY KEY REFERENCES auth.users ON DELETE CASCADE);
 CREATE TABLE public.actividad_diaria(user_id uuid REFERENCES auth.users ON DELETE CASCADE,dia date,PRIMARY KEY(user_id,dia));
 CREATE TABLE public.products_services(id uuid PRIMARY KEY,creador_id uuid REFERENCES profiles ON DELETE CASCADE,titulo text,tipo text DEFAULT 'producto',created_at timestamptz DEFAULT now(),estatus text DEFAULT 'disponible',is_hidden boolean DEFAULT false);
 CREATE TABLE public.chats(id uuid PRIMARY KEY,comprador_id uuid,vendedor_id uuid,ultimo_producto_id uuid,created_at timestamptz DEFAULT now());
 CREATE TABLE public.messages(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),chat_id uuid REFERENCES chats ON DELETE CASCADE,autor_id uuid REFERENCES auth.users ON DELETE CASCADE,publicacion_id uuid,texto text,message_type text DEFAULT 'user_text',is_hidden boolean DEFAULT false,created_at timestamptz DEFAULT now());
 CREATE TABLE public.favorites(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),usuario_id uuid REFERENCES auth.users ON DELETE CASCADE,producto_id uuid REFERENCES products_services ON DELETE CASCADE,created_at timestamptz DEFAULT now(),UNIQUE(usuario_id,producto_id));
 CREATE TABLE public.sale_confirmations(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),buyer_id uuid REFERENCES auth.users ON DELETE CASCADE,seller_id uuid REFERENCES auth.users ON DELETE CASCADE,product_id uuid REFERENCES products_services ON DELETE CASCADE,chat_id uuid,status text DEFAULT 'pending_confirmation',completed_at timestamptz,buyer_confirmed boolean DEFAULT false,seller_confirmed boolean DEFAULT false,cantidad integer DEFAULT 1,buyer_confirmed_at timestamptz,seller_confirmed_at timestamptz,precio_acordado numeric DEFAULT 10,purchase_intent_message_id uuid);
 CREATE TABLE purchase_requests(id uuid PRIMARY KEY,buyer_id uuid,created_at timestamptz,status text,expires_at timestamptz);
 CREATE TABLE request_responses(seller_id uuid,request_id uuid,created_at timestamptz);
 CREATE TABLE store_follows(follower_id uuid,store_id uuid,created_at timestamptz);
 CREATE TABLE reviews(reviewer_id uuid,reviewed_id uuid,review_type text,created_at timestamptz);
 CREATE TABLE community_posts(author_id uuid,created_at timestamptz);
 CREATE TABLE community_members(user_id uuid,left_at timestamptz);
 ALTER TABLE messages ENABLE ROW LEVEL SECURITY;
 CREATE POLICY own_message ON messages FOR INSERT TO authenticated WITH CHECK(autor_id=auth.uid() AND message_type='user_text' AND EXISTS(SELECT 1 FROM chats WHERE id=chat_id AND auth.uid() IN(comprador_id,vendedor_id)));
 CREATE POLICY own_message_read ON messages FOR SELECT TO authenticated USING(EXISTS(SELECT 1 FROM chats WHERE id=chat_id AND auth.uid() IN(comprador_id,vendedor_id)));
 GRANT SELECT ON chats TO authenticated; GRANT INSERT(id,chat_id,autor_id,texto,message_type),SELECT ON messages TO authenticated;
 ALTER TABLE sale_confirmations ENABLE ROW LEVEL SECURITY;
 CREATE POLICY own_sales ON sale_confirmations FOR SELECT TO authenticated USING(auth.uid() IN(buyer_id,seller_id));
 GRANT SELECT ON sale_confirmations TO authenticated;
 GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
`);
for(const u of [seller,other,buyer,admin,moderator,internal]){
 await db.query('INSERT INTO auth.users(id,email_confirmed_at) VALUES($1,now());',[u]);
 await db.query('INSERT INTO profiles(id,nombre,es_vendedor) VALUES($1,$2,$3)',[u,'fixture',u===seller||u===other]);
}
await db.query("INSERT INTO user_roles VALUES($1,'admin'),($2,'moderator')",[admin,moderator]);
await db.query('INSERT INTO cuentas_internas VALUES($1)',[internal]);
await db.query("INSERT INTO products_services(id,creador_id,titulo,tipo) VALUES($1,$2,'Igual','producto'),($3,$2,'Igual','servicio')",[pub,seller,pub2]);
await db.query('INSERT INTO chats(id,comprador_id,vendedor_id,ultimo_producto_id) VALUES($1,$2,$3,$4)',[chat,buyer,seller,pub]);
await db.exec(await readFile(new URL('../supabase/migrations/20261102120400_metricas_externas.sql',import.meta.url),'utf8'));
await db.exec(migration);
await db.exec(await readMigration('20261214004000_metricas_revocar_publicaciones_con_where.sql'));
// The opposition list is owned by the other statistics system: use its real DDL.
const oppositionList=(await readMigration('20261216090000_interacciones_por_seccion.sql'))
 .match(/CREATE TABLE IF NOT EXISTS actividad_panel_privada\.interacciones_exclusiones[\s\S]*?service_role;/)?.[0];
assert.ok(oppositionList,'20261216090000 no longer creates the opposition list');
await db.exec(`CREATE SCHEMA actividad_panel_privada; ${oppositionList}`);
const bodies=()=>scalar("SELECT pg_get_functiondef('metricas_privadas.externa(uuid)'::regprocedure)||pg_get_functiondef('metricas_privadas.purgar()'::regprocedure)");
const originalBodies=await bodies();
const respectOpposition=await readMigration('20261221200000_metricas_respetar_oposicion.sql');
await db.exec(`BEGIN;${respectOpposition};COMMIT;`);
// 20261222150000 needs the whole statistics system: take the report as it leaves it.
const statistics=(await readMigration('20261222150000_oposicion_en_estadisticas.sql')).replace(/\r\n/g,'\n');
for(const piece of [/CREATE VIEW actividad_panel_privada\.cuentas_reales[\s\S]*?;\n/,/CREATE OR REPLACE FUNCTION metricas_privadas\.construir[\s\S]*?\nEND \$\$;/,
 /CREATE OR REPLACE FUNCTION public\.obtener_metricas_admin[\s\S]*?\nEND \$\$;/]){
 const sql=statistics.match(piece)?.[0];assert.ok(sql,`20261222150000 no longer has ${piece}`);await db.exec(sql);
}
const pilotOnly=await readMigration('20261223120000_metricas_solo_del_piloto.sql');
const reportBody=()=>scalar("SELECT pg_get_functiondef('metricas_privadas.construir(uuid,integer)'::regprocedure)");
const originalReport=await reportBody();
await db.exec(`BEGIN;${pilotOnly};COMMIT;`);
const leavingErases=await readMigration('20261223234500_metricas_al_salir_del_piloto.sql');
await db.exec(`BEGIN;${leavingErases};COMMIT;`);
const reportWithList=await reportBody();
const adminWithoutList=await readMigration('20261231004600_estadisticas_admin_sin_lista.sql');
await db.exec(`BEGIN;${adminWithoutList};COMMIT;`);
const baseIndex=process.argv.indexOf('--base-output');
if(baseIndex>=0){await writeFile(process.argv[baseIndex+1],base.join(';\n'),'utf8');process.exit(0);}
await test('disabled by default; anonymous has no reader; private schema/tables denied',async()=>{
 assert.equal((await role(buyer,'SELECT iniciar_sesion_metricas($1)',[pub])).habilitada,false);
 assert.equal((await role(seller,'SELECT obtener_metricas_vendedor(30)')).estado,'sin_medicion');
 for(const query of ['SELECT obtener_metricas_vendedor(7)','SELECT * FROM metricas_privadas.senales','SELECT metricas_privadas.purgar()'])
  await assert.rejects(()=>role(null,query,[],'anon'),e=>e.code==='42501');
 await assert.rejects(()=>role(buyer,'SELECT obtener_metricas_admin(30)'),e=>e.code==='42501');
 await assert.rejects(()=>role(moderator,'SELECT obtener_metricas_admin(30)'),e=>e.code==='42501');
 for(const table of ['sesiones','senales','episodios','hechos','contextos','origen_altas'])
  assert.equal(await scalar("SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass",[`metricas_privadas.${table}`]),true);
});
await db.query('INSERT INTO metricas_privadas.piloto_vendedores VALUES($1)',[seller]);
await db.exec('UPDATE metricas_privadas.configuracion SET captura=true,panel=true');
const startSession=(actor,listing=pub,previous=null)=>role(actor,'SELECT iniciar_sesion_metricas($1,$2)',[listing,previous]);
const session=(await startSession(buyer)).sesion_id;
const signal=(actor,type,uuid,exposure=null,sessionId=session,product=pub)=>role(actor,'SELECT registrar_evento_comportamiento($1,$2,$3,$4,$5,$6,1)',[type,product,'inicio',uuid,sessionId,exposure]);
await test('a session starts and renews only for a listing of the pilot',async()=>{
 const nonPilot=id(105);
 await db.query("INSERT INTO products_services(id,creador_id,titulo) VALUES($1,$2,'Outside the pilot')",[nonPilot,other]);
 const stored=()=>scalar("SELECT jsonb_agg(to_jsonb(s) ORDER BY s.id) FROM metricas_privadas.sesiones s");
 const before=await stored();
 await assert.rejects(()=>role(null,'SELECT iniciar_sesion_metricas($1)',[pub],'anon'),e=>e.code==='42501');
 for(const [actor,listing] of [[buyer,nonPilot],[buyer,id(999)],[buyer,null],[seller,pub],[internal,pub]]){
  assert.equal((await startSession(actor,listing)).habilitada,false);
  assert.equal((await startSession(actor,listing,session)).habilitada,false);
 }
 await db.query('INSERT INTO user_blocks VALUES($1,$2)',[seller,buyer]);
 assert.equal((await startSession(buyer,pub,session)).habilitada,false);
 await db.query('DELETE FROM user_blocks WHERE blocker_id=$1 AND blocked_id=$2',[seller,buyer]);
 assert.deepEqual(await stored(),before,'nothing is stored or renewed outside the pilot');
 // The app asks on every first message: outside the pilot, or in someone else's chat, the answer is a plain no.
 for(const [actor,listing] of [[buyer,nonPilot],[buyer,id(999)],[other,pub],[seller,pub]])
  assert.deepEqual(await role(actor,'SELECT crear_contexto_consulta_metricas($1,$2)',[chat,listing]),{contexto_id:null,estado:'desactivado'});
 assert.equal(await scalar('SELECT count(*)::int FROM metricas_privadas.contextos'),0);
 assert.equal((await signal(buyer,'explore_impression',id(312),null,session,nonPilot)).capturado,false);
 assert.equal((await startSession(buyer,pub2,session)).sesion_id,session,'one session covers every listing of the pilot');
});
await test('cards that ask at the same time share one session; one that asks later starts another',async()=>{
 const count=()=>scalar('SELECT count(*)::int FROM metricas_privadas.sesiones WHERE actor=$1',[buyer]);
 const before=await count();
 for(const listing of [pub,pub2])assert.equal((await startSession(buyer,listing)).sesion_id,session);
 assert.equal(await count(),before);
 await db.query("UPDATE metricas_privadas.sesiones SET creada_en=creada_en-interval '10 seconds' WHERE id=$1",[session]);
 const later=(await startSession(buyer)).sesion_id;
 assert.notEqual(later,session);assert.equal(await count(),before+1);
 await db.query('DELETE FROM metricas_privadas.sesiones WHERE id=$1',[later]);
});
await test('technical and business idempotency, account isolation, canonical exposure',async()=>{
 const impression=id(301);assert.equal((await signal(buyer,'explore_impression',impression)).motivo,'registrado');
 assert.equal((await signal(buyer,'explore_impression',impression)).motivo,'repetido');
 assert.equal((await signal(buyer,'explore_impression',id(302))).exposicion_id,impression);
 assert.equal((await signal(other,'listing_open',id(303))).capturado,false);
 assert.equal((await signal(seller,'listing_open',id(304))).capturado,false);
 assert.equal((await signal(internal,'listing_open',id(305))).capturado,false);
 assert.equal((await signal(buyer,'listing_open',id(306),id(999))).capturado,false);
 assert.equal((await signal(buyer,'listing_open',id(307),impression)).capturado,true);
 assert.equal((await signal(buyer,'listing_open',id(307),impression)).motivo,'repetido');
 assert.equal((await signal(buyer,'listing_open',id(308),impression)).capturado,true);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.senales WHERE evento='listing_open'"),2);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.episodios WHERE origen='explorar' AND apertura_en IS NOT NULL"),1);
 const renewal=await startSession(buyer,pub,session);assert.equal(renewal.sesion_id,session);
 await assert.rejects(()=>signal(buyer,'sale_completed',id(310)),e=>e.code==='22023');
});
let context;
await test('empty context is not contact; persisted human message and unambiguous reply produce one fact each',async()=>{
 context=(await role(buyer,'SELECT crear_contexto_consulta_metricas($1,$2)',[chat,pub])).contexto_id;
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='contacto'"),0);
 await role(buyer,'INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[id(401),chat,buyer,'private-recognizable-text',context]);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='contacto'"),1);
 await assert.rejects(()=>role(buyer,'SELECT vincular_mensaje_metricas($1,$2)',[context,id(401)]),e=>e.code==='42883');
 await role(seller,'INSERT INTO messages(id,chat_id,autor_id,texto) VALUES($1,$2,$3,$4) RETURNING id',[id(402),chat,seller,'one matching query']);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='respuesta'"),1);
 // Distinct transaction ensures strictly later domain timestamp.
 await role(seller,'INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[id(403),chat,seller,'answer',context]);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='respuesta'"),1);
 await assert.rejects(()=>role(other,'SELECT * FROM metricas_privadas.contextos'),e=>e.code==='42501');
 assert.doesNotMatch(JSON.stringify((await db.query('SELECT * FROM metricas_privadas.hechos')).rows),/private-recognizable-text/);
});
await test('favorites are transactional; re-add counts once per pair in period; confirmed operation quantity is separate',async()=>{
 await db.query('INSERT INTO favorites(id,usuario_id,producto_id) VALUES($1,$2,$3)',[id(501),buyer,pub]);
 await db.query('DELETE FROM favorites WHERE id=$1',[id(501)]);
 await db.query('INSERT INTO favorites(id,usuario_id,producto_id) VALUES($1,$2,$3)',[id(502),buyer,pub]);
 assert.equal(await scalar("SELECT count(DISTINCT(actor,publicacion_id))::int FROM metricas_privadas.hechos WHERE tipo='favorito'"),1);
 await db.query("INSERT INTO sale_confirmations(id,buyer_id,seller_id,product_id,chat_id,status,completed_at,buyer_confirmed,seller_confirmed,cantidad,precio_acordado) VALUES($1,$2,$3,$4,$5,'completed',now(),true,true,3,30)",[id(601),buyer,seller,pub,chat]);
 await db.query('UPDATE sale_confirmations SET status=status WHERE id=$1',[id(601)]);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='venta'"),1);
 assert.equal(await scalar("SELECT cantidad FROM metricas_privadas.hechos WHERE tipo='venta'"),3);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.episodios WHERE origen='explorar' AND venta_en IS NOT NULL"),1);
 const r=await role(seller,'SELECT obtener_metricas_vendedor(30)');assert.equal(r.resumen.ventas.valor,1);assert.equal(r.resumen.unidades.valor,3);
 const otherReport=await role(other,'SELECT obtener_metricas_vendedor(30)');assert.equal(otherReport.publicaciones.length,0);
 await assert.rejects(()=>role(buyer,"INSERT INTO sale_confirmations(id) VALUES($1)",[id(602)]),e=>e.code==='42501');
});
await test('analytics failure cannot roll back a domain message and creates aggregate health evidence',async()=>{
 await db.exec("CREATE FUNCTION metricas_privadas.fixture_failure() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'fixture'; END$$; CREATE TRIGGER fixture_failure BEFORE INSERT ON metricas_privadas.hechos FOR EACH ROW EXECUTE FUNCTION metricas_privadas.fixture_failure();");
 const c=(await role(buyer,'SELECT crear_contexto_consulta_metricas($1,$2)',[chat,pub2])).contexto_id;
 await role(buyer,'INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[id(404),chat,buyer,'still delivered',c]);
 assert.equal(await scalar('SELECT count(*)::int FROM messages WHERE id=$1',[id(404)]),1);
 assert.equal(await scalar("SELECT sum(fallos)::int FROM metricas_privadas.salud WHERE metrica='mensaje'"),1);
 await db.exec('DROP TRIGGER fixture_failure ON metricas_privadas.hechos; DROP FUNCTION metricas_privadas.fixture_failure();');
});
await test('the hourly alarm reads that evidence: today, yesterday as already over, and nothing older',async()=>{
 const alarm=()=>revisarCaptura(async sql=>(await db.query(sql)).rows);
 const daysAgo=n=>db.query("UPDATE metricas_privadas.salud SET dia=(now() AT TIME ZONE 'America/Mexico_City')::date-$1::int WHERE metrica='mensaje'",[n]);
 assert.deepEqual(await alarm(),[{metrica:'mensaje',deHoy:true}]);
 await daysAgo(1);assert.deepEqual(await alarm(),[{metrica:'mensaje',deHoy:false}]);
 await daysAgo(2);assert.deepEqual(await alarm(),[]);
 await daysAgo(0);
});
await test('persisted queries survive a listing switch; repeated texts, ambiguous or explicit replies and reversed roles',async()=>{
 const open=(shopper,listing)=>role(shopper,'SELECT crear_contexto_consulta_metricas($1,$2)',[chat,listing]);
 const message=(sender,n,query=null,reply=null)=>role(sender,
  'INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id,metricas_respuesta_a) VALUES($1,$2,$3,$4,$5,$6) RETURNING metricas_contexto_id',
  [id(n),chat,sender,'query or reply',query,reply]);
 assert.equal((await open(buyer,pub)).contexto_id,context);
 await message(buyer,410,context);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='contacto' AND publicacion_id=$1",[pub]),1);
 const contextB=(await open(buyer,pub2)).contexto_id;
 await db.query('UPDATE chats SET ultimo_producto_id=$1 WHERE id=$2',[pub2,chat]);
 await message(buyer,411,contextB);
 assert.equal(await message(seller,412),null,'two persisted queries are ambiguous even if one has been answered');
 assert.equal(await message(seller,413,null,id(999)),null,'invalid explicit selection must not fall back');
 assert.equal(await message(seller,414,null,id(401)),context,'selection follows the persisted question for item A');
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='respuesta' AND publicacion_id=$1",[pub2]),0);
 assert.equal(await message(seller,415,null,id(411)),contextB);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='respuesta' AND publicacion_id=$1",[pub2]),1);
 assert.equal(await scalar('SELECT metricas_respuesta_a FROM messages WHERE id=$1',[id(415)]),null);
 const reverseListing=id(103);
 await db.query("INSERT INTO products_services(id,creador_id,titulo) VALUES($1,$2,'Buyer-owned item')",[reverseListing,buyer]);
 await db.query('INSERT INTO metricas_privadas.piloto_vendedores VALUES($1)',[buyer]);
 const reverseContext=(await open(seller,reverseListing)).contexto_id;
 assert.equal(await message(seller,416,reverseContext),reverseContext);
 assert.equal(await message(buyer,417,null,id(416)),reverseContext);
 assert.deepEqual((await db.query("SELECT actor,vendedor_id FROM metricas_privadas.hechos WHERE tipo='respuesta' AND publicacion_id=$1",[reverseListing])).rows,
  [{actor:seller,vendedor_id:buyer}]);
});
await test('unlinked direct opens and persisted domain intents use only the current 168-hour episode',async()=>{
 const actor=other,otherChat=id(202),oldEpisode=id(92),intent=id(420);
 await db.query('INSERT INTO chats(id,comprador_id,vendedor_id,ultimo_producto_id) VALUES($1,$2,$3,$4)',[otherChat,seller,actor,pub2]);
 await db.query(`INSERT INTO metricas_privadas.episodios(id,actor,publicacion_id,vendedor_id,origen,inicio,fin,apertura_en)
  VALUES($1,$2,$3,$4,'ficha',now()-interval '168 hours',now(),now()-interval '168 hours')`,[oldEpisode,actor,pub,seller]);
 const actualSession=(await startSession(actor)).sesion_id;
 for(const event of [id(321),id(322)]){
  assert.equal((await role(actor,'SELECT registrar_evento_comportamiento($1,$2,$3,$4,$5)',
   ['listing_open',pub,'compartido',event,actualSession])).capturado,true);
 }
 await assert.rejects(()=>role(actor,"INSERT INTO messages(chat_id,autor_id,texto,message_type) VALUES($1,$2,'invalid','purchase_intent') RETURNING id",
  [otherChat,actor]),e=>e.code==='42501');
 await db.query("INSERT INTO messages(id,chat_id,autor_id,publicacion_id,texto,message_type) VALUES($1,$2,$3,$4,'domain intent','purchase_intent')",
  [intent,otherChat,actor,pub]);
 assert.equal(await scalar('SELECT count(*)::int FROM metricas_privadas.episodios WHERE actor=$1 AND publicacion_id=$2',[actor,pub]),2);
 assert.equal(await scalar('SELECT contacto_en FROM metricas_privadas.episodios WHERE id=$1',[oldEpisode]),null);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.episodios WHERE actor=$1 AND publicacion_id=$2 AND origen='ficha' AND contacto_en IS NOT NULL",[actor,pub]),1);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.episodios WHERE actor=$1 AND publicacion_id=$2 AND origen='explorar'",[actor,pub]),0);
 const intentContext=await scalar('SELECT id FROM metricas_privadas.contextos WHERE primer_mensaje=$1',[intent]);
 assert.equal(await role(seller,`INSERT INTO messages(id,chat_id,autor_id,texto,metricas_respuesta_a)
  VALUES($1,$2,$3,'selected domain intent',$4) RETURNING metricas_contexto_id`,[id(421),otherChat,seller,intent]),intentContext);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.hechos WHERE tipo='respuesta' AND contexto_id=$1",[intentContext]),1);
});
await test('campaign nonce before verified signup, repeated callbacks and existing-account rejection',async()=>{
 await db.exec("INSERT INTO metricas_privadas.campanas(codigo,canal,medio,activa,hasta) VALUES('opaque_campaign_01','whatsapp','qr',true,now()+interval '30 days')");
 const t=await role(null,"SELECT preparar_origen_alta('opaque_campaign_01')",[],'anon');assert.ok(t.token);
 const fresh=id(7);await db.query('INSERT INTO auth.users(id,email_confirmed_at) VALUES($1,now())',[fresh]);
 assert.equal((await role(fresh,'SELECT registrar_origen_alta($1)',[t.token])).estado,'pendiente');
 await db.query('INSERT INTO profiles(id,nombre) VALUES($1,$2)',[fresh,'new']);
 assert.equal((await role(fresh,'SELECT registrar_origen_alta($1)',[t.token])).estado,'registrado');
 assert.equal((await role(fresh,'SELECT registrar_origen_alta($1)',[id(999)])).estado,'repetido');
 const t2=await role(null,"SELECT preparar_origen_alta('opaque_campaign_01')",[],'anon');
 assert.equal((await role(buyer,'SELECT registrar_origen_alta($1)',[t2.token])).estado,'desconocido');
 await db.exec("UPDATE metricas_privadas.tokens_origen SET vence_en=now()-interval '1 second'");
 assert.equal((await role(buyer,'SELECT registrar_origen_alta($1)',[t2.token])).estado,'desconocido');
});
await test('anonymous preparation has enforced storage budget even without Next',async()=>{
 await db.exec("INSERT INTO metricas_privadas.tokens_origen(codigo) SELECT 'opaque_campaign_01' FROM generate_series(1,200)");
 assert.equal((await role(null,"SELECT preparar_origen_alta('opaque_campaign_01')",[],'anon')).token,null);
});
const block=await scalar("SELECT (date_trunc('week',now() AT TIME ZONE 'America/Mexico_City')-interval '14 days') AT TIME ZONE 'America/Mexico_City'");
const blockEnd=new Date(block.getTime()+7*86400000);
async function historicalPair(n,stage,listing=pub,vendor=seller){
 const listingOffset=listing===pub2?50000:0;
 const actor=id(1000+n),sid=id(2000+n),impression=id(3000+n+listingOffset),t=new Date(block.getTime()+3600000+n*60000);
 await db.query('INSERT INTO auth.users(id,email_confirmed_at) VALUES($1,now()) ON CONFLICT DO NOTHING',[actor]);
 await db.query("INSERT INTO profiles(id,nombre) VALUES($1,'historical') ON CONFLICT DO NOTHING",[actor]);
 await db.query('INSERT INTO metricas_privadas.sesiones(id,actor) VALUES($1,$2) ON CONFLICT DO NOTHING',[sid,actor]);
 await db.query("INSERT INTO metricas_privadas.senales(id,actor,publicacion_id,vendedor_id,sesion_id,evento,superficie,recibida_en) VALUES($1,$2,$3,$4,$5,'explore_impression','inicio',$6)",[impression,actor,listing,vendor,sid,t]);
 if(stage>=2)await db.query("INSERT INTO metricas_privadas.senales(id,actor,publicacion_id,vendedor_id,sesion_id,evento,superficie,exposicion_id,recibida_en) VALUES($1,$2,$3,$4,$5,'listing_open','inicio',$6,$7)",[id(4000+n+listingOffset),actor,listing,vendor,sid,impression,new Date(t.getTime()+60000)]);
 await db.query(`INSERT INTO metricas_privadas.episodios(actor,publicacion_id,vendedor_id,origen,inicio,fin,apertura_en,contacto_en,respuesta_en,venta_en)
 VALUES($1,$2,$3,'explorar',$4,$4::timestamptz+interval '168 hours',CASE WHEN $5>=2 THEN $4::timestamptz+interval '1 minute' END,
 CASE WHEN $5>=3 THEN $4::timestamptz+interval '2 minutes' END,CASE WHEN $5>=4 THEN $4::timestamptz+interval '3 minutes' END,CASE WHEN $5>=5 THEN $4::timestamptz+interval '4 minutes' END)`,[actor,listing,vendor,t,stage]);
 if(stage>=2)await db.query(`INSERT INTO metricas_privadas.episodios(actor,publicacion_id,vendedor_id,origen,inicio,fin,apertura_en,contacto_en)
 VALUES($1,$2,$3,'ficha',$4,$4::timestamptz+interval '168 hours',$4,CASE WHEN $5>=3 THEN $4::timestamptz+interval '1 minute' END)`,[actor,listing,vendor,new Date(t.getTime()+60000),stage]);
}
async function clearHistorical(){
 await db.query('DELETE FROM metricas_privadas.episodios WHERE inicio>=$1 AND inicio<$2',[block,blockEnd]);
 await db.query('DELETE FROM metricas_privadas.senales WHERE recibida_en>=$1 AND recibida_en<$2',[block,blockEnd]);
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
}
await test('mature 8→5→3→2→1 exact internally; API suppresses cells and complements',async()=>{
 await db.query('UPDATE metricas_privadas.configuracion SET inicio=$1',[new Date(block.getTime()-86400000)]);
 await db.query('UPDATE metricas_privadas.piloto_vendedores SET desde=$1',[new Date(block.getTime()-86400000)]);
 await db.query("INSERT INTO metricas_privadas.cobertura SELECT metric,'todas',($1::timestamptz AT TIME ZONE 'America/Mexico_City')::date+i,true FROM unnest(ARRAY['visual','dominio','alta','visita']) metric CROSS JOIN generate_series(0,13) AS i ON CONFLICT DO NOTHING",[block]);
 for(let n=0;n<8;n++)await historicalPair(n,n<1?5:n<2?4:n<3?3:n<5?2:1);
 const counts=(await db.query("SELECT count(*)::int i,count(apertura_en)::int a,count(contacto_en)::int c,count(respuesta_en)::int r,count(venta_en)::int v FROM metricas_privadas.episodios WHERE origen='explorar' AND inicio>=$1 AND inicio<$2",[block,blockEnd])).rows[0];
 assert.deepEqual(Object.values(counts),[8,5,3,2,1]);
 assert.equal(await scalar('SELECT metricas_privadas.privacidad($1,$2,$3)',[seller,block,blockEnd]),false);
 const report=await role(seller,'SELECT obtener_metricas_vendedor(30)');
 assert.equal(report.estado,'muestra_insuficiente');assert.deepEqual(report.embudo.etapas.ventas,{estado:'muestra_insuficiente'});
 assert.deepEqual(report.resumen.ctr_explorar,{estado:'muestra_insuficiente'});
 assert.doesNotMatch(JSON.stringify(report),/historical|actor|comprador|@/);
 await clearHistorical();
 for(let n=20;n<26;n++)await historicalPair(n,n<25?2:1);
 assert.equal(await scalar('SELECT metricas_privadas.privacidad($1,$2,$3)',[seller,block,blockEnd]),false,'5 converted out of 6 has unsafe complement 1');
 await clearHistorical();
});
await test('CTR complement in another exposure and overlapping publication groups suppress protected totals',async()=>{
 for(let n=40;n<45;n++)await historicalPair(n,3);
 await db.query(`INSERT INTO metricas_privadas.senales(id,actor,publicacion_id,vendedor_id,sesion_id,evento,superficie,recibida_en)
  SELECT $1,actor,publicacion_id,vendedor_id,sesion_id,evento,'buscar',recibida_en FROM metricas_privadas.senales WHERE id=$2`,[id(9040),id(3040)]);
 assert.equal(await scalar('SELECT metricas_privadas.privacidad($1,$2,$3)',[seller,block,blockEnd]),false,
  'one unlinked exposure is a different privacy cell even for an account with a linked exposure');
 assert.deepEqual((await role(seller,'SELECT obtener_metricas_vendedor(7)')).resumen.ctr_explorar,{estado:'muestra_insuficiente'});
 await db.query('DELETE FROM metricas_privadas.senales WHERE id=$1',[id(9040)]);
 for(let n=44;n<49;n++)await historicalPair(n,3,pub2);
 assert.equal(await scalar('SELECT metricas_privadas.privacidad($1,$2,$3)',[seller,block,blockEnd]),false,
  'both publications have five actors but their intersection and complements have fewer than five');
 assert.deepEqual((await role(seller,'SELECT obtener_metricas_vendedor(30)')).publicaciones[1].impresiones,{estado:'muestra_insuficiente'});
 await clearHistorical();
});
await test('safe group of five, linked CTR, all-origins conversion, frozen 7/30 behavior',async()=>{
 for(let n=30;n<35;n++){
  await historicalPair(n,3);
  await db.query(`INSERT INTO metricas_privadas.senales(id,actor,publicacion_id,vendedor_id,sesion_id,evento,superficie,recibida_en)
   SELECT $1,actor,publicacion_id,vendedor_id,sesion_id,evento,'buscar',recibida_en FROM metricas_privadas.senales WHERE id=$2`,[id(9000+n),id(3000+n)]);
  await db.query(`INSERT INTO metricas_privadas.senales(id,actor,publicacion_id,vendedor_id,sesion_id,evento,superficie,recibida_en)
   SELECT $1,actor,$3,vendedor_id,sesion_id,'listing_open','compartido',recibida_en FROM metricas_privadas.senales WHERE id=$2`,[id(10000+n),id(3000+n),pub2]);
  await db.query(`INSERT INTO metricas_privadas.episodios(actor,publicacion_id,vendedor_id,origen,inicio,fin,apertura_en,contacto_en)
   SELECT actor,$2,vendedor_id,origen,inicio,fin,apertura_en,contacto_en FROM metricas_privadas.episodios
   WHERE actor=$1 AND origen='ficha'`,[id(1000+n),pub2]);
 }
 let report=await role(seller,'SELECT obtener_metricas_vendedor(30)');assert.equal(report.estado,'completo');
 assert.equal(report.embudo.etapas.impresiones.valor,5);assert.equal(report.embudo.etapas.contactos.valor,5);
 assert.equal(report.resumen.impresiones.valor,10);
 assert.deepEqual(report.resumen.ctr_explorar,{estado:'completo',valor:0.5,numerador:5,denominador:10});
 assert.deepEqual(report.resumen.conversion_ficha_contacto,{estado:'completo',valor:1,numerador:10,denominador:10});
 assert.equal(report.publicaciones[0].id,pub);assert.equal(report.publicaciones[1].id,pub2);assert.equal(report.publicaciones[1].tipo,'servicio');
 assert.deepEqual(report.publicaciones[1].impresiones,{estado:'completo',valor:0});
 assert.deepEqual(report.publicaciones[1].ctr_explorar,{estado:'sin_medicion'});
 assert.equal(report.publicaciones[1].conversion_ficha_contacto.denominador,5);
 await historicalPair(35,1);
 const refreshed=await role(seller,'SELECT obtener_metricas_vendedor(7)');
 assert.deepEqual(refreshed.embudo,report.embudo);assert.deepEqual(refreshed.resumen.impresiones,report.resumen.impresiones);
 assert.equal(refreshed.periodo_operativo.dias,7);assert.equal(refreshed.periodo.dias,7);
 await db.query('DELETE FROM auth.users WHERE id=$1',[id(1035)]);
 const erased=await role(seller,'SELECT obtener_metricas_vendedor(7)');assert.equal(erased.estado,'sin_medicion');
 assert.deepEqual(erased.resumen.impresiones,{estado:'sin_medicion'});
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas'); // independent next fixture, not a production recalc API
});
const leaver=id(10),leaverListing=id(106);
await db.query('INSERT INTO auth.users(id,email_confirmed_at) VALUES($1,now())',[leaver]);
await db.query("INSERT INTO profiles(id,nombre,es_vendedor) VALUES($1,'fixture',true)",[leaver]);
await db.query("INSERT INTO products_services(id,creador_id,titulo) VALUES($1,$2,'Leaving the pilot')",[leaverListing,leaver]);
const enter=(since=null)=>db.query('INSERT INTO metricas_privadas.piloto_vendedores(vendedor_id,desde) VALUES($1,coalesce($2::timestamptz,now()))',[leaver,since]);
const leave=()=>db.query('DELETE FROM metricas_privadas.piloto_vendedores WHERE vendedor_id=$1',[leaver]);
const leaverReport=()=>role(leaver,'SELECT obtener_metricas_vendedor(30)');
// Nothing measured is shown, not even a zero. The sales are the seller's own and stay while the panel is theirs.
const hidden=(r,panel)=>{assert.equal(r.panel_habilitado,panel);assert.equal(r.estado,'sin_medicion');
 assert.doesNotMatch(JSON.stringify(panel?{...r,resumen:{...r.resumen,ventas:0,unidades:0},publicaciones:r.publicaciones.map(p=>({...p,ventas:0,unidades:0}))}:r),/"(valor|numerador|denominador|tasa)":/);};
await test('a seller outside the pilot has no panel; leaving it empties the closed report, also after coming back',async()=>{
 const before=new Date(block.getTime()-86400000);
 await enter(before);
 for(let n=60;n<65;n++)await historicalPair(n,1,leaverListing,leaver);
 const open=await leaverReport();assert.equal(open.panel_habilitado,true);assert.equal(open.captura_habilitada,true);
 assert.equal(open.resumen.impresiones.valor,5);
 const outsider=await role(other,'SELECT obtener_metricas_vendedor(30)');
 hidden(outsider,false);assert.equal(outsider.captura_habilitada,false);assert.deepEqual(outsider.publicaciones,[]);
 await leave();
 const removed=await leaverReport();hidden(removed,false);assert.equal(removed.captura_habilitada,false);assert.deepEqual(removed.publicaciones,[]);
 assert.equal((await startSession(buyer,leaverListing,session)).habilitada,false);
 assert.equal(await scalar('SELECT revocada AND contenido IS NULL FROM metricas_privadas.publicaciones_cerradas WHERE ambito=$1',[leaver]),true);
 await enter(before);
 hidden(await leaverReport(),true);
 await leave();
 await db.query('DELETE FROM metricas_privadas.publicaciones_cerradas WHERE ambito=$1',[leaver]);
});
await test('leaving the pilot erases what was measured of that seller; the domain and the other sellers stay',async()=>{
 const measured=['senales','episodios','contextos','hechos'],column=table=>table==='contextos'?'vendedor':'vendedor_id';
 const count=async sign=>Object.fromEntries(await Promise.all(measured.map(async table=>
  [table,await scalar(`SELECT count(*)::int FROM metricas_privadas.${table} WHERE ${column(table)}${sign}$1`,[leaver])])));
 const leaverChat=id(204);
 await enter();
 await db.query('INSERT INTO chats(id,comprador_id,vendedor_id,ultimo_producto_id) VALUES($1,$2,$3,$4)',[leaverChat,buyer,leaver,leaverListing]);
 const own=(await startSession(buyer,leaverListing)).sesion_id;
 assert.equal((await signal(buyer,'explore_impression',id(330),null,own,leaverListing)).capturado,true);
 const query=(await role(buyer,'SELECT crear_contexto_consulta_metricas($1,$2)',[leaverChat,leaverListing])).contexto_id;
 await role(buyer,'INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[id(430),leaverChat,buyer,'question',query]);
 await role(leaver,'INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[id(431),leaverChat,leaver,'answer',query]);
 await db.query('INSERT INTO favorites(id,usuario_id,producto_id) VALUES($1,$2,$3)',[id(530),buyer,leaverListing]);
 await db.query("INSERT INTO sale_confirmations(id,buyer_id,seller_id,product_id,chat_id,status,completed_at,buyer_confirmed,seller_confirmed,cantidad,precio_acordado) VALUES($1,$2,$3,$4,$5,'completed',now(),true,true,1,10)",[id(630),buyer,leaver,leaverListing,leaverChat]);
 assert.deepEqual(await count('='),{senales:1,episodios:1,contextos:1,hechos:4},'contact, reply, favorite and sale');
 const others=await count('<>');
 for(const [table,n] of Object.entries(others))assert.ok(n>0,`the fixture has ${table} of other sellers`);
 await leave();
 assert.deepEqual(await count('='),{senales:0,episodios:0,contextos:0,hechos:0});
 assert.deepEqual(await count('<>'),others);
 assert.equal(await scalar("SELECT string_agg(texto,',' ORDER BY id) FROM messages WHERE chat_id=$1",[leaverChat]),'question,answer');
 assert.equal(await scalar('SELECT count(*)::int FROM favorites WHERE id=$1',[id(530)]),1);
 assert.equal(await scalar('SELECT status FROM sale_confirmations WHERE id=$1',[id(630)]),'completed');
 // Nothing can be kept about somebody who is not in the pilot, whoever writes it.
 await assert.rejects(()=>historicalPair(66,1,leaverListing,leaver),e=>e.code==='23503');
 await db.query('DELETE FROM auth.users WHERE id=$1',[id(1066)]);
 // The seller goes on answering that chat as always.
 assert.equal(await role(leaver,'INSERT INTO messages(id,chat_id,autor_id,texto) VALUES($1,$2,$3,$4) RETURNING metricas_contexto_id',[id(432),leaverChat,leaver,'later']),null);
 await db.query('DELETE FROM sale_confirmations WHERE id=$1',[id(630)]);
});
await test('the closed weekly report of the administration counted that seller too: leaving empties it, unless the week was before them',async()=>{
 const adminReport=()=>role(admin,'SELECT obtener_metricas_admin(30)');
 const seen=r=>{assert.deepEqual(r.publicaciones,[],'the administration gets totals, no listings');return r.resumen.impresiones;};
 const kept=()=>scalar("SELECT contenido IS NOT NULL AND NOT revocada FROM metricas_privadas.publicaciones_cerradas WHERE ambito='admin'");
 const reopen=()=>db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
 await enter(new Date(block.getTime()-86400000));
 for(let n=70;n<75;n++)await historicalPair(n,1,leaverListing,leaver);
 assert.deepEqual(seen(await adminReport()),{estado:'completo',valor:15});assert.equal(await kept(),true);
 await leave();
 assert.equal(await kept(),false);
 assert.deepEqual(seen(await adminReport()),{estado:'sin_medicion'},'nor is that week closed again without them: the difference would tell');
 // That week has nothing of somebody who entered when it was over.
 for(const [since,stays] of [[new Date(blockEnd.getTime()-1000),false],[blockEnd,true],[null,true]]){
  await reopen();await enter(since);await adminReport();assert.equal(await kept(),true);
  await leave();assert.equal(await kept(),stays,String(since));
 }
 await db.query('DELETE FROM auth.users WHERE id=ANY($1::uuid[])',[[70,71,72,73,74].map(n=>id(1000+n))]);
 await reopen();
});
await test('more than 500 listings do not make the administration report partial; a seller with that many still gets no list',async()=>{
 await db.query("INSERT INTO products_services(id,creador_id,titulo) SELECT ('00000000-0000-4000-9000-'||lpad(n::text,12,'0'))::uuid,$1,'Many' FROM generate_series(1,501) n",[seller]);
 const report=await role(admin,'SELECT obtener_metricas_admin(30)');
 assert.equal(report.estado,'completo');assert.deepEqual(report.publicaciones,[]);
 assert.deepEqual(report.resumen.impresiones,{estado:'completo',valor:10});
 const own=await role(seller,'SELECT obtener_metricas_vendedor(30)');assert.equal(own.estado,'parcial');assert.deepEqual(own.publicaciones,[]);
 await db.query("DELETE FROM products_services WHERE titulo='Many'");
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
 const few=await role(seller,'SELECT obtener_metricas_vendedor(30)');assert.equal(few.estado,'completo');assert.ok(few.publicaciones.length>0,'with fewer, the list is there as always');
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
});
await test('whoever enters later, or comes back, sees no zeros for the weeks that were not measured',async()=>{
 await enter();
 const since=await scalar('SELECT desde FROM metricas_privadas.piloto_vendedores WHERE vendedor_id=$1',[leaver]);
 const late=await leaverReport();
 hidden(late,true);assert.equal(late.captura_habilitada,true);
 assert.equal(new Date(late.inicio_cobertura).getTime(),since.getTime(),'the panel says since when that seller is measured');
 assert.deepEqual(late.resumen.ventas,{estado:'completo',valor:0},'their own sales do show');
 await db.query('UPDATE metricas_privadas.piloto_vendedores SET desde=$1 WHERE vendedor_id=$2',[block,leaver]);
 assert.equal((await leaverReport()).estado,'completo','in the pilot since that Monday, the week is whole');
 await db.query('DELETE FROM metricas_privadas.publicaciones_cerradas WHERE ambito=$1',[leaver]);
 // The date of the seller never moves the start of the capture back.
 await db.query("UPDATE metricas_privadas.piloto_vendedores SET desde=$1::timestamptz-interval '1 year' WHERE vendedor_id=$2",[block,leaver]);
 assert.equal(new Date((await leaverReport()).inicio_cobertura).getTime(),block.getTime()-86400000);
 // Deleting the account takes the row of the pilot and what hangs from it.
 await historicalPair(66,1,leaverListing,leaver);
 await db.query('DELETE FROM auth.users WHERE id=ANY($1::uuid[])',[[leaver,...[60,61,62,63,64,66].map(n=>id(1000+n))]]);
 assert.equal(await scalar('SELECT count(*)::int FROM metricas_privadas.senales WHERE vendedor_id=$1',[leaver]),0);
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas'); // independent next fixture
});
await test('leaving the pilot waits for a report being closed; if emptying it fails, the panel turns off and the removal goes on',async()=>{
 // PGlite has one connection: check that the lock is already held when the report looks at the pilot.
 await db.exec('BEGIN');
 try{
  await db.exec(`CREATE OR REPLACE FUNCTION metricas_privadas.construir(p_vendedor uuid,p_dias integer) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$ BEGIN
   RAISE EXCEPTION 'locks held: %',(SELECT count(*) FROM pg_catalog.pg_locks WHERE locktype='advisory'); END $$`);
  await assert.rejects(()=>role(seller,'SELECT obtener_metricas_vendedor(30)'),/locks held: 1/);
 }finally{await db.exec('ROLLBACK');}
 await db.exec('BEGIN');
 try{
  await db.exec('ALTER TABLE metricas_privadas.publicaciones_cerradas RENAME TO unavailable');
  await db.query('DELETE FROM metricas_privadas.piloto_vendedores WHERE vendedor_id=$1',[seller]);
  assert.equal(await scalar('SELECT panel FROM metricas_privadas.configuracion'),false);
  assert.equal(await scalar("SELECT fallos FROM metricas_privadas.salud WHERE metrica='revocacion'"),1);
 }finally{await db.exec('ROLLBACK');}
});
await test('admin AAL2, exact civil D7, disjoint source suppression, governed activity and real contract',async()=>{
 await assert.rejects(()=>role(admin,'SELECT obtener_metricas_admin(30)',[],'authenticated','aal1'),e=>e.code==='42501');
 const signup=new Date(block.getTime()+23*3600000+59*60000);
 for(let n=0;n<10;n++){
  const actor=id(5000+n);await db.query('INSERT INTO auth.users(id,created_at,email_confirmed_at) VALUES($1,$2,now())',[actor,signup]);
  await db.query("INSERT INTO profiles(id,nombre,created_at,es_vendedor) VALUES($1,'d7',$2,$3)",[actor,signup,n<5]);
  if(n<4)await db.query("INSERT INTO actividad_diaria VALUES($1,($2::timestamptz AT TIME ZONE 'America/Mexico_City')::date+7)",[actor,signup]);
  if(n<5){await db.query("INSERT INTO actividad_diaria VALUES($1,($2::timestamptz AT TIME ZONE 'America/Mexico_City')::date+1)",[actor,signup]);await db.query("INSERT INTO purchase_requests(id,buyer_id,created_at) VALUES($1,$2,$3)",[id(6000+n),actor,signup]);}
 }
 await db.query("INSERT INTO actividad_diaria VALUES($1,($2::timestamptz AT TIME ZONE 'America/Mexico_City')::date+6),($3,($2::timestamptz AT TIME ZONE 'America/Mexico_City')::date+8)",[id(5000),signup,id(5009)]);
 await db.query("INSERT INTO metricas_privadas.origen_altas(usuario_id,codigo,canal,medio) VALUES($1,'opaque_campaign_01','whatsapp','qr')",[id(5000)]);
 let report=await role(admin,'SELECT obtener_metricas_admin(30)');
 assert.equal(report.retencion_d7.cohortes[0].estado,'muestra_insuficiente');assert.equal(report.retencion_d7.cohortes[0].numerador,undefined);
 assert.deepEqual(report.origen_registros.canales,[],'small origin categories are not disclosed even as labels');
 assert.equal(report.origen_registros.estado,'muestra_insuficiente');
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
 await db.query("INSERT INTO actividad_diaria VALUES($1,($2::timestamptz AT TIME ZONE 'America/Mexico_City')::date+7)",[id(5004),signup]);
 for(let n=1;n<5;n++)await db.query("INSERT INTO metricas_privadas.origen_altas(usuario_id,codigo,canal,medio) VALUES($1,'opaque_campaign_01','whatsapp','qr')",[id(5000+n)]);
 report=await role(admin,'SELECT obtener_metricas_admin(7)');
 assert.deepEqual(report.retencion_d7.cohortes[0],{dia:signup.toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'}),estado:'completo',numerador:5,denominador:10,tasa:0.5});
 assert.equal(report.activos_por_accion.valor,5);assert.equal(report.visitas_autenticadas.valor,5);assert.equal(report.vendedores_con_rol.valor,7);
 assert.deepEqual(report.origen_registros.canales.map(c=>c.valor).sort(),[5,5]);
 assert.equal(report.periodo_operativo.dias,7,'admin operations share canonical protected week regardless of requested filter');
 contract={seller:await role(seller,'SELECT obtener_metricas_vendedor(30)'),admin:report};
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
 await db.query('DELETE FROM metricas_privadas.origen_altas WHERE usuario_id=$1',[id(5004)]);
 await db.query("INSERT INTO metricas_privadas.origen_altas(usuario_id,codigo,canal,medio) VALUES($1,'opaque_campaign_01','whatsapp','qr')",[id(5005)]);
 report=await role(admin,'SELECT obtener_metricas_admin(30)');
 assert.equal(report.retencion_d7.cohortes[0].numerador,5);
 assert.deepEqual(report.origen_registros,{estado:'muestra_insuficiente',canales:[]},'5/5 origin and D7 marginals intersect in 1/4 cells');
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
 await db.query('INSERT INTO purchase_requests(id,buyer_id,created_at) VALUES($1,$2,$3)',[id(6010),id(5005),signup]);
 report=await role(admin,'SELECT obtener_metricas_admin(30)');
 assert.deepEqual(report.activos_por_accion,{estado:'muestra_insuficiente'});
 assert.deepEqual(report.visitas_autenticadas,{estado:'muestra_insuficiente'},'the six active and five visiting accounts leave a complement of one');
 await db.query('DELETE FROM purchase_requests WHERE id=$1',[id(6010)]);
 await db.query('UPDATE sale_confirmations SET completed_at=$1 WHERE id=$2',[signup,id(601)]);
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
 report=await role(admin,'SELECT obtener_metricas_admin(30)');
 assert.deepEqual(report.resumen.ventas,{estado:'muestra_insuficiente'},'a single buyer must not be exposed through admin operational sales');
 await db.query('UPDATE sale_confirmations SET completed_at=now() WHERE id=$1',[id(601)]);
 await db.exec('DELETE FROM metricas_privadas.publicaciones_cerradas');
 await db.query("INSERT INTO metricas_privadas.publicaciones_cerradas(ambito,semana,rol_publicado) VALUES('admin',$1,6)",[new Date(block.getTime()-7*86400000)]);
 report=await role(admin,'SELECT obtener_metricas_admin(7)');
 assert.deepEqual(report.vendedores_con_rol,{estado:'muestra_insuficiente'},'the prior weekly role count differs by one');
 await db.query("UPDATE metricas_privadas.cobertura SET completa=false WHERE metrica='visita' AND dia=($1::timestamptz AT TIME ZONE 'America/Mexico_City')::date+7",[signup]);
 const incomplete=await role(admin,'SELECT obtener_metricas_admin(30)');assert.equal(incomplete.retencion_d7.cohortes[0].estado,'sin_medicion');
 assert.equal(incomplete.retencion_d7.cohortes[0].numerador,undefined);
 await db.query("UPDATE metricas_privadas.cobertura SET completa=true WHERE metrica='visita' AND dia=($1::timestamptz AT TIME ZONE 'America/Mexico_City')::date+7",[signup]);
 await scalar('SELECT metricas_privadas.purgar()');
 const stillRevoked=await role(admin,'SELECT obtener_metricas_admin(7)');
 assert.equal(stillRevoked.estado,'sin_medicion');
 assert.deepEqual(stillRevoked.origen_registros.canales,[]);
 assert.deepEqual(stillRevoked.resumen.ventas,{estado:'sin_medicion'});
});
const opposed=id(8),opposedSeller=id(9),opposedListing=id(104),opposedChat=id(203);
const oppose=account=>db.query('INSERT INTO actividad_panel_privada.interacciones_exclusiones(usuario_id) VALUES($1)',[account]);
// Every table that keeps a buyer or a seller, and the columns that name them.
const linkable={origen_altas:['usuario_id'],hechos:['actor','vendedor_id'],episodios:['actor','vendedor_id'],
 contextos:['comprador','vendedor'],senales:['actor','vendedor_id'],sesiones:['actor'],piloto_vendedores:['vendedor_id'],
 publicaciones_cerradas:['ambito']};
async function storedRows(accounts){
 const rows={};
 for(const [table,columns] of Object.entries(linkable)){
  const mine=columns.map(column=>`${column}=ANY($1)`).join(' OR ');
  rows[table]=(await db.query(`SELECT count(*) FILTER(WHERE ${mine})::int mine,count(*) FILTER(WHERE NOT(${mine}))::int others FROM metricas_privadas.${table}`,[accounts])).rows[0];
 }
 return rows;
}
await test('whoever opposed is not captured, as buyer or as seller, and the domain keeps working',async()=>{
 for(const [account,sells] of [[opposed,false],[opposedSeller,true]]){
  await db.query('INSERT INTO auth.users(id,email_confirmed_at) VALUES($1,now())',[account]);
  await db.query("INSERT INTO profiles(id,nombre,es_vendedor) VALUES($1,'opposed',$2)",[account,sells]);
 }
 await db.query("INSERT INTO products_services(id,creador_id,titulo) VALUES($1,$2,'Opposed listing')",[opposedListing,opposedSeller]);
 await db.query('INSERT INTO metricas_privadas.piloto_vendedores VALUES($1)',[opposedSeller]);
 await db.query('INSERT INTO chats(id,comprador_id,vendedor_id,ultimo_producto_id) VALUES($1,$2,$3,$4)',[opposedChat,opposed,seller,pub]);
 const message=(sender,n,query=null)=>role(sender,'INSERT INTO messages(id,chat_id,autor_id,texto,metricas_contexto_id) VALUES($1,$2,$3,$4,$5) RETURNING id',[id(n),opposedChat,sender,'opposed text',query]);
 const sale=(n,from,to,listing)=>db.query("INSERT INTO sale_confirmations(id,buyer_id,seller_id,product_id,status,completed_at,buyer_confirmed,seller_confirmed) VALUES($1,$2,$3,$4,'completed',now(),true,true)",[id(n),from,to,listing]);
 // Before the opposition both sides leave a trace.
 const own=(await startSession(opposed)).sesion_id;
 const visitor=(await startSession(buyer)).sesion_id;
 assert.equal((await signal(opposed,'explore_impression',id(8001),null,own)).motivo,'registrado');
 assert.equal((await signal(opposed,'listing_open',id(8002),id(8001),own)).motivo,'registrado');
 assert.equal((await signal(buyer,'listing_open',id(8003),null,visitor,opposedListing)).motivo,'registrado');
 const query=(await role(opposed,'SELECT crear_contexto_consulta_metricas($1,$2)',[opposedChat,pub])).contexto_id;
 await message(opposed,8101,query);
 await db.query('INSERT INTO favorites(id,usuario_id,producto_id) VALUES($1,$2,$3)',[id(8201),opposed,pub]);
 await sale(8301,buyer,opposedSeller,opposedListing);
 await db.query("INSERT INTO metricas_privadas.origen_altas(usuario_id,codigo,canal,medio) VALUES($1,'opaque_campaign_01','whatsapp','qr')",[opposed]);
 // The row a seller leaves when they open their own weekly report.
 await db.query("INSERT INTO metricas_privadas.publicaciones_cerradas(ambito,semana,contenido) VALUES($1,now(),'{}')",[opposedSeller]);
 const before=await storedRows([opposed,opposedSeller]);
 for(const table of Object.keys(linkable))assert.ok(before[table].mine>0,`the fixture must leave a trace in ${table}`);

 await oppose(opposed);await oppose(opposedSeller);
 assert.equal((await startSession(opposed)).habilitada,false);
 assert.equal((await startSession(buyer,opposedListing)).habilitada,false);
 assert.equal((await signal(opposed,'listing_open',id(8004),null,own)).motivo,'excluido');
 assert.equal((await signal(buyer,'listing_open',id(8005),null,visitor,opposedListing)).motivo,'excluido');
 assert.equal((await role(opposed,'SELECT crear_contexto_consulta_metricas($1,$2)',[opposedChat,pub2])).estado,'desactivado');
 await message(opposed,8102,query);await message(seller,8103,query);
 await db.query('INSERT INTO favorites(id,usuario_id,producto_id) VALUES($1,$2,$3)',[id(8202),opposed,pub2]);
 await sale(8302,opposed,seller,pub);
 assert.deepEqual(await storedRows([opposed,opposedSeller]),before,'nothing new is stored after the opposition');
 assert.equal(await scalar('SELECT count(*)::int FROM messages WHERE chat_id=$1',[opposedChat]),3);
 assert.equal(await scalar('SELECT count(*)::int FROM favorites WHERE usuario_id=$1',[opposed]),2);
 assert.equal(await scalar("SELECT count(*)::int FROM sale_confirmations WHERE buyer_id=$1 AND status='completed'",[opposed]),1);
});
await test('the hourly purge erases what was stored about them, removes them from the pilot and leaves the rest',async()=>{
 const before=await storedRows([opposed,opposedSeller]);
 await scalar('SELECT metricas_privadas.purgar()');
 const after=await storedRows([opposed,opposedSeller]);
 for(const table of Object.keys(linkable))assert.deepEqual(after[table],{mine:0,others:before[table].others},table);
 assert.equal(await scalar('SELECT count(*)::int FROM messages WHERE chat_id=$1 AND metricas_contexto_id IS NOT NULL',[opposedChat]),0);
 assert.equal(await scalar('SELECT texto FROM messages WHERE id=$1',[id(8101)]),'opposed text');
 // Still in the pilot, their own panel would show the sale above as a measured zero.
 const own=await role(opposedSeller,'SELECT obtener_metricas_vendedor(30)');
 assert.deepEqual(own.resumen.ventas,{estado:'sin_medicion'});
});
await test('an opposition voids the reports already opened, like an internal account does',async()=>{
 const probe=()=>db.query("SELECT revocada,contenido FROM metricas_privadas.publicaciones_cerradas WHERE ambito='probe'");
 const open=()=>db.query("INSERT INTO metricas_privadas.publicaciones_cerradas(ambito,semana,contenido) VALUES('probe','2026-01-05','{}') ON CONFLICT(ambito,semana) DO UPDATE SET revocada=false,contenido='{}'");
 const withdraw=()=>db.query('DELETE FROM actividad_panel_privada.interacciones_exclusiones WHERE usuario_id=$1',[opposed]);
 for(const change of [withdraw,()=>oppose(opposed)]){
  await open();await change();
  assert.deepEqual((await probe()).rows,[{revocada:true,contenido:null}]);
 }
 await db.query("DELETE FROM metricas_privadas.publicaciones_cerradas WHERE ambito='probe'");
});
await test('the configuration row cannot be deleted: without it every capture guard reads NULL and stays on',async()=>{
 for(const statement of ['DELETE FROM metricas_privadas.configuracion','TRUNCATE metricas_privadas.configuracion']){
  await db.exec('BEGIN');
  try{await assert.rejects(()=>db.exec(statement),/captura=false/);}finally{await db.exec('ROLLBACK');}
 }
 assert.equal(await scalar('SELECT captura FROM metricas_privadas.configuracion WHERE id'),true);
 for(const helper of ['externa(uuid)','purgar()','proteger_configuracion()'])for(const [name,allowed] of [['anon',false],['authenticated',false],['service_role',true]])
  assert.equal(await scalar("SELECT has_function_privilege($1,$2,'EXECUTE')",[name,`metricas_privadas.${helper}`]),allowed,`${name} ${helper}`);
});
await test('deleting a message uses an index for the reference to itself instead of scanning the table',async()=>{
 // The statement the foreign key runs, planned with a parameter as the server does:
 // a partial index only serves it if the planner can prove its condition.
 await db.exec(`SET enable_seqscan=off;SET plan_cache_mode=force_generic_plan;
  PREPARE reference(uuid) AS UPDATE ONLY public.messages SET metricas_respuesta_a=NULL WHERE $1 OPERATOR(pg_catalog.=) metricas_respuesta_a;`);
 const plan=(await db.query(`EXPLAIN EXECUTE reference('${id(401)}')`)).rows.map(row=>row['QUERY PLAN']).join('\n');
 await db.exec('DEALLOCATE reference;RESET plan_cache_mode;RESET enable_seqscan;');
 assert.match(plan,/metricas_messages_respuesta_a/);
});
await test('its own rollback restores the previous functions; both files can run twice',async()=>{
 const rollback=await readFile(new URL('../docs/rollback/20261221200000_metricas_respetar_oposicion_rollback.sql',import.meta.url),'utf8');
 await db.exec(rollback);await db.exec(rollback);
 assert.equal(await bodies(),originalBodies);
 assert.equal(await scalar("SELECT metricas_privadas.externa($1)",[opposed]),true);
 assert.equal(await scalar("SELECT count(*)::int FROM pg_trigger WHERE tgname IN('metricas_oposicion','metricas_configuracion_fija')"),0);
 assert.equal(await scalar("SELECT to_regclass('public.metricas_messages_respuesta_a')"),null);
 for(let run=0;run<2;run++)await db.exec(`BEGIN;${respectOpposition};COMMIT;`);
 assert.equal(await scalar("SELECT metricas_privadas.externa($1)",[opposed]),false);
});
await test('the administration report without the list can run twice, stops on an unknown body and has its own rollback',async()=>{
 const rollback=await readFile(new URL('../docs/rollback/20261231004600_estadisticas_admin_sin_lista_rollback.sql',import.meta.url),'utf8');
 const stops=async(sql,why)=>{try{await assert.rejects(()=>db.exec(sql),why);}finally{await db.exec('ROLLBACK');}};
 await db.exec(`CREATE SCHEMA supabase_migrations;CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY,name text);
  INSERT INTO supabase_migrations.schema_migrations VALUES('20261231004500','before'),('20261231004600','estadisticas_admin_sin_lista');`);
 const current=await reportBody();
 await db.exec(`BEGIN;${adminWithoutList};COMMIT;`);assert.equal(await reportBody(),current);
 await db.exec(current.replace('dia_fin:=dia_inicio+7;','dia_fin:=dia_inicio+6;'));const unknown=await reportBody();assert.notEqual(unknown,current);
 await stops(`BEGIN;${adminWithoutList};COMMIT;`,/no es el revisado/);await stops(rollback,/No se revierte nada/);
 assert.equal(await reportBody(),unknown);await db.exec(current);
 for(let run=0;run<2;run++){await db.exec(rollback);assert.equal(await reportBody(),reportWithList);}
 assert.equal(await scalar("SELECT string_agg(version,',') FROM supabase_migrations.schema_migrations"),'20261231004500');
 await db.exec(`BEGIN;${adminWithoutList};COMMIT;`);assert.equal(await reportBody(),current);
 for(const [name,allowed] of [['anon',false],['authenticated',false],['service_role',true]])
  assert.equal(await scalar("SELECT has_function_privilege($1,'metricas_privadas.construir(uuid,integer)','EXECUTE')",[name]),allowed,name);
 // The rollbacks below are of what came before.
 await db.exec(rollback);await db.exec('DROP SCHEMA supabase_migrations CASCADE');
});
await test('the migration that erases on leaving has its own rollback, before the one of the pilot, and stops if it is applied twice',async()=>{
 const read=name=>readFile(new URL(`../docs/rollback/${name}`,import.meta.url),'utf8');
 const rollback=await read('20261223234500_metricas_al_salir_del_piloto_rollback.sql');
 const stops=async sql=>{try{await assert.rejects(()=>db.exec(sql),/cuerpo vivo no es el revisado|Cambió después de esta migración/);}finally{await db.exec('ROLLBACK');}};
 const parents=()=>scalar(`SELECT string_agg(conrelid::regclass::text||'>'||confrelid::regclass::text||confdeltype::text,' ' ORDER BY conrelid::regclass::text)
  FROM pg_constraint WHERE contype='f' AND conname IN('contextos_vendedor_fkey','episodios_vendedor_id_fkey','hechos_vendedor_id_fkey','senales_vendedor_id_fkey')`);
 const to=table=>['contextos','episodios','hechos','senales'].map(name=>`metricas_privadas.${name}>${table}c`).join(' ');
 await db.exec(`CREATE SCHEMA supabase_migrations;CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY,name text);
  INSERT INTO supabase_migrations.schema_migrations VALUES('20261223120000','before'),('20261223234500','metricas_al_salir_del_piloto'),('20261223235000','after');`);
 const current=await reportBody(),rows=()=>scalar('SELECT count(*)::int FROM metricas_privadas.senales');
 const kept=await rows();assert.ok(kept>0);
 assert.equal(await parents(),to('metricas_privadas.piloto_vendedores'));
 await stops(await read('20261223120000_metricas_solo_del_piloto_rollback.sql'));
 await stops(`BEGIN;${leavingErases};COMMIT;`);
 await db.exec(rollback);await stops(rollback);
 assert.equal(await scalar("SELECT string_agg(version,',' ORDER BY version) FROM supabase_migrations.schema_migrations"),'20261223120000,20261223235000');
 await db.exec('DROP SCHEMA supabase_migrations CASCADE');
 assert.notEqual(await reportBody(),current);assert.equal(await parents(),to('profiles'));
 assert.equal(await scalar("SELECT count(*)::int FROM information_schema.columns WHERE table_name='piloto_vendedores' AND column_name='desde'"),0);
 assert.equal(await rows(),kept,'what was measured stays');
});
await test('the pilot-only migration has its own rollback and stops if it is applied twice',async()=>{
 const rollback=await readFile(new URL('../docs/rollback/20261223120000_metricas_solo_del_piloto_rollback.sql',import.meta.url),'utf8');
 const stops=async sql=>{try{await assert.rejects(()=>db.exec(sql),/cuerpo vivo no es el revisado|Cambió después de esta migración/);}finally{await db.exec('ROLLBACK');}};
 const callable=args=>scalar("SELECT has_function_privilege('authenticated',to_regprocedure($1),'EXECUTE')",[`public.iniciar_sesion_metricas(${args})`]);
 const current=await reportBody();
 // The ledger the server keeps: the rollback takes out its own row and no other.
 await db.exec(`CREATE SCHEMA supabase_migrations;CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY,name text);
  INSERT INTO supabase_migrations.schema_migrations VALUES('20261222150000','before'),('20261223120000','metricas_solo_del_piloto'),('20261223200000','after');`);
 await stops(`BEGIN;${pilotOnly};COMMIT;`);
 await db.exec(rollback);await stops(rollback);
 assert.equal(await scalar("SELECT string_agg(version,',' ORDER BY version) FROM supabase_migrations.schema_migrations"),'20261222150000,20261223200000');
 assert.equal(await reportBody(),originalReport);
 assert.equal(await callable('uuid'),true);assert.equal(await callable('uuid,uuid'),null);
 assert.equal(await scalar("SELECT to_regprocedure('metricas_privadas.revocar_vendedor_piloto()')"),null);
 await db.exec(`BEGIN;${pilotOnly};COMMIT;`);
 assert.equal(await reportBody(),current);
 assert.equal(await callable('uuid,uuid'),true);assert.equal(await callable('uuid'),null);
 for(const [name,allowed] of [['anon',false],['authenticated',false],['service_role',true]])
  assert.equal(await scalar("SELECT has_function_privilege($1,'metricas_privadas.revocar_vendedor_piloto()','EXECUTE')",[name]),allowed,name);
 await db.exec(`BEGIN;${leavingErases};COMMIT;`);
});
await test('retention runs with capture disabled and removes expired linkable data while keeping the domain',async()=>{
 await db.exec(`UPDATE metricas_privadas.configuracion SET captura=false;
  UPDATE metricas_privadas.origen_altas SET registrada_en=now()-interval '1081 hours';
  UPDATE metricas_privadas.hechos SET ocurrio_en=now()-interval '1081 hours';
  UPDATE metricas_privadas.contextos SET creada_en=now()-interval '1081 hours';
  UPDATE metricas_privadas.senales SET recibida_en=now()-interval '1081 hours';
  UPDATE metricas_privadas.episodios SET inicio=now()-interval '1081 hours',fin=now()-interval '913 hours';
  UPDATE metricas_privadas.sesiones SET creada_en=now()-interval '1081 hours',vence_en=now()-interval '1080 hours';
  UPDATE metricas_privadas.tokens_origen SET vence_en=now()-interval '1 second';
  UPDATE metricas_privadas.auditoria SET fecha=now()-interval '1081 hours';
  INSERT INTO metricas_privadas.publicaciones_cerradas(ambito,semana) VALUES('admin',now()-interval '60 days');`);
 assert.equal((await startSession(buyer)).habilitada,false);
 assert.equal((await role(admin,'SELECT obtener_metricas_admin(7)')).estado,'sin_medicion');
 await scalar('SELECT metricas_privadas.purgar()');
 for(const table of ['origen_altas','hechos','contextos','senales','episodios','sesiones','tokens_origen'])
  assert.equal(await scalar(`SELECT count(*)::int FROM metricas_privadas.${table}`),0,table);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.auditoria WHERE fecha<now()-interval '1080 hours'"),0);
 assert.equal(await scalar("SELECT count(*)::int FROM metricas_privadas.publicaciones_cerradas WHERE semana<now()-interval '60 days'"),0);
 assert.equal(await scalar('SELECT count(*)::int FROM messages WHERE metricas_contexto_id IS NOT NULL OR metricas_respuesta_a IS NOT NULL'),0);
 assert.equal(await scalar('SELECT texto FROM messages WHERE id=$1',[id(401)]),'private-recognizable-text');
 assert.equal(await scalar('SELECT status FROM sale_confirmations WHERE id=$1',[id(601)]),'completed');
});
await test('rollback is repeatable and preserves authenticated chat, sales, favorites and governed metrics',async()=>{
 const rollback=await readFile(new URL('../docs/rollback/20261202120000_metricas_comportamiento_privadas_rollback.sql',import.meta.url),'utf8');
 const send=(n)=>role(buyer,'INSERT INTO messages(id,chat_id,autor_id,texto) VALUES($1,$2,$3,$4) RETURNING id',[id(n),chat,buyer,'domain continues']);
 const sale=(actor)=>role(actor,'SELECT cantidad FROM sale_confirmations WHERE id=$1',[id(601)]);
 const governed=()=>role(null,'SELECT count(*)::int FROM public.metricas_semanales_externas(4)',[],'service_role');
 assert.equal(await send(418),id(418));
 assert.equal(await sale(buyer),3);
 assert.equal(await governed(),4);
 await db.exec(rollback);
 await db.exec(rollback);
 assert.equal(await scalar("SELECT to_regnamespace('metricas_privadas')"),null);
 assert.equal(await scalar("SELECT to_regprocedure('public.obtener_metricas_admin(integer)')"),null);
 assert.equal(await scalar("SELECT count(*)::int FROM pg_proc WHERE proname='iniciar_sesion_metricas'"),0);
 assert.equal(await scalar("SELECT count(*)::int FROM pg_trigger WHERE tgname LIKE 'metricas_%'"),0);
 assert.equal(await scalar("SELECT count(*)::int FROM information_schema.columns WHERE table_name='messages' AND column_name LIKE 'metricas_%'"),0);
 assert.equal(await send(419),id(419));
 assert.equal(await sale(buyer),3);
 assert.equal(await sale(other),undefined);
 assert.equal(await scalar('SELECT count(*)::int FROM favorites WHERE id=$1',[id(502)]),1);
 assert.equal(await scalar('SELECT count(*)::int FROM chats WHERE id=$1',[chat]),1);
 assert.equal(await governed(),4);
 await oppose(other);
 assert.equal(await scalar('SELECT count(*)::int FROM actividad_panel_privada.interacciones_exclusiones WHERE usuario_id=$1',[other]),1,'the opposition list survives');
});
console.log(`OK: ${tests} isolated SQL cases; no remote database; concurrent sessions not simulated`);
const outputIndex=process.argv.indexOf('--contract-output');
if(outputIndex>=0){assert.ok(contract);await writeFile(process.argv[outputIndex+1],JSON.stringify(contract,null,2),'utf8');}
await db.close();
